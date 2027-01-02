// A WebTransport session carried by Shadow's relay (src/server/native-relay.mjs), with the same methods
// as stomp-h3's WtSession, which is what STomp drives (its src/transport/webTransportHost.ts).
//
// One binary WebSocket message per frame: [type u8][stream id u32 BE][payload]. The first client
// message is text JSON: { url, joinScript }. Our stream ids are even, the server's odd.
export const T = {
  // client → server
  DATAGRAM: 0x01,
  UNI_OPEN: 0x02,
  BIDI_OPEN: 0x03,
  STREAM_DATA: 0x04,
  STREAM_FIN: 0x05,
  STREAM_RESET: 0x06, // payload: u32 error code
  CLOSE: 0x08, // payload: u32 code + utf8 reason
  // server → client
  READY: 0x10, // payload: u32 maxDatagramSize
  S_DATAGRAM: 0x11,
  S_UNI_OPEN: 0x12,
  S_BIDI_OPEN: 0x13,
  S_STREAM_DATA: 0x14,
  S_STREAM_FIN: 0x15,
  CLOSED: 0x17, // payload: u32 code + utf8 reason (a clean close)
  FAILED: 0x18, // payload: utf8 reason
};

const OPEN_TIMEOUT = 25_000;
const CHUNK = 128 * 1024;
const SEND_AHEAD = 1 << 20; // what may wait in the WebSocket before writes wait (and datagrams are dropped)
const MAX_DATAGRAMS = 1024; // kept while nobody reads

/** Values for one reader at a time; `end()` answers every read after the last value. */
class Queue {
  items = [];
  ended = false;
  push(value) {
    if (this.ended) return;
    if (this.reader) this.reader(value), (this.reader = null);
    else this.items.push(value);
  }
  end() {
    this.ended = true;
    this.reader?.(undefined);
    this.reader = null;
  }
  next() {
    if (this.items.length) return Promise.resolve(this.items.shift());
    if (this.ended) return Promise.resolve(undefined);
    return new Promise((resolve) => (this.reader = resolve));
  }
}

const u32 = (n) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
};

export class RelaySession {
  protocol = "";
  max_datagram_size = 1200;
  streams = new Map(); // id -> Queue of received chunks
  datagrams = new Queue();
  incomingUni = new Queue();
  incomingBidi = new Queue();
  nextId = 0;
  over = false;

  /** Resolves with a session once the game server answered; rejects with the relay's reason. */
  static open(relay, request, Socket = WebSocket) {
    return new Promise((resolve, reject) => {
      const ws = new Socket(relay);
      ws.binaryType = "arraybuffer";
      const session = new RelaySession(ws);
      const fail = (reason) => {
        clearTimeout(timer);
        reject(new Error(`handshake: ${reason}`));
        ws.close();
      };
      const timer = setTimeout(() => fail("timed out"), OPEN_TIMEOUT);
      ws.onopen = () => ws.send(JSON.stringify(request));
      ws.onclose = () => (session.ready ? session.lose() : fail("the relay closed the connection"));
      ws.onmessage = ({ data }) => {
        if (typeof data === "string") return;
        const bytes = new Uint8Array(data);
        if (session.ready) return session.receive(bytes);
        if (bytes[0] !== T.READY) return fail(new TextDecoder().decode(bytes.subarray(5)) || "refused");
        clearTimeout(timer);
        session.ready = true;
        session.max_datagram_size = new DataView(data).getUint32(5);
        resolve(session);
      };
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.ready = false;
    this.ended = new Promise((resolve, reject) => Object.assign(this, { resolveEnd: resolve, rejectEnd: reject }));
    this.ended.catch(() => {});
  }

  send(type, id, payload) {
    if (this.over || this.ws.readyState !== 1) return;
    const out = new Uint8Array(5 + (payload?.byteLength ?? 0));
    out[0] = type;
    new DataView(out.buffer).setUint32(1, id >>> 0);
    if (payload) out.set(payload, 5);
    this.ws.send(out);
  }

  receive(bytes) {
    const type = bytes[0];
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const id = view.getUint32(1);
    const payload = bytes.slice(5);
    if (type === T.S_DATAGRAM) {
      if (this.datagrams.items.length >= MAX_DATAGRAMS) this.datagrams.items.shift();
      this.datagrams.push(payload);
    } else if (type === T.S_UNI_OPEN || type === T.S_BIDI_OPEN) {
      this.streams.set(id, new Queue());
      (type === T.S_UNI_OPEN ? this.incomingUni : this.incomingBidi).push(id);
    } else if (type === T.S_STREAM_DATA) this.streams.get(id)?.push(payload);
    else if (type === T.S_STREAM_FIN) this.streams.get(id)?.end();
    else if (type === T.CLOSED) this.finishSession({ closeCode: view.getUint32(5), reason: new TextDecoder().decode(bytes.subarray(9)) });
    else if (type === T.FAILED) this.lose();
  }

  finishSession(info) {
    if (this.over) return;
    this.over = true;
    if (info) this.resolveEnd(info);
    else this.rejectEnd(new Error("lost: the relay connection ended"));
    for (const queue of [this.datagrams, this.incomingUni, this.incomingBidi, ...this.streams.values()]) queue.end();
    this.ws.close();
  }
  lose() {
    this.finishSession(null);
  }

  // ---- what STomp calls

  async open_bi() {
    return this.open(T.BIDI_OPEN);
  }
  async open_uni() {
    return this.open(T.UNI_OPEN);
  }
  open(type) {
    if (this.over) throw new Error("gone");
    const id = (this.nextId += 2);
    this.streams.set(id, new Queue());
    this.send(type, id);
    return id;
  }
  accept_bi() {
    return this.incomingBidi.next();
  }
  accept_uni() {
    return this.incomingUni.next();
  }
  async read(id, max) {
    const queue = this.streams.get(id);
    const bytes = await queue?.next();
    if (this.over && !bytes) throw new Error("gone");
    if (!bytes || bytes.byteLength <= max) return bytes;
    queue.items.unshift(bytes.slice(max));
    return bytes.slice(0, max);
  }
  async write(id, data) {
    for (let at = 0; at < data.byteLength; at += CHUNK) {
      while (!this.over && this.ws.bufferedAmount > SEND_AHEAD) await new Promise((resolve) => setTimeout(resolve, 5));
      if (this.over) throw new Error("gone");
      this.send(T.STREAM_DATA, id, data.subarray(at, at + CHUNK));
    }
  }
  async finish(id) {
    this.send(T.STREAM_FIN, id);
  }
  reset(id, code) {
    this.send(T.STREAM_RESET, id, u32(code));
  }
  stop(id) {
    this.streams.get(id)?.end();
  }
  release(id) {
    this.streams.delete(id);
  }
  send_datagram(data) {
    if (this.over || data.byteLength > this.max_datagram_size || this.ws.bufferedAmount > SEND_AHEAD) return false;
    this.send(T.DATAGRAM, 0, data);
    return true;
  }
  read_datagram() {
    return this.datagrams.next();
  }
  close(code, reason) {
    const text = new TextEncoder().encode(reason);
    const payload = new Uint8Array(4 + text.byteLength);
    payload.set(u32(code));
    payload.set(text, 4);
    this.send(T.CLOSE, 0, payload);
    this.finishSession({ closeCode: code, reason });
  }
  closed() {
    return this.ended;
  }
}
