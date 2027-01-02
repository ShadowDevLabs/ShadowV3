// A game's live connection on a WebSocket of its own, to the same Wisp server. STomp opens it as one
// more stream in the WebSocket that carries everything else: there each packet waits for what's queued
// before it, so while a map or a skin downloads the other players stand still and then jump (measured
// on a 25 Mbit/s line: up to 580 ms late, 24 usually). On a line of its own it waits for nothing.
//
// Wisp v1 (what a server speaks when no subprotocol is asked for), with one stream:
// [type u8][stream id u32 LE][payload].
const CONNECT = 1;
const DATA = 2;
const CONTINUE = 3;
const CLOSE = 4;
const UDP = 2;
const STREAM = 1;
const OPEN_TIMEOUT = 2000;
const KEEP = 1024; // packets kept while nobody reads; QUIC sends again what's lost
const SEND_AHEAD = 1 << 18; // bytes waiting to go out, past which new packets are dropped: late is no use

function packet(type, payload) {
  const out = new Uint8Array(5 + payload.byteLength);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, STREAM, true);
  out.set(payload, 5);
  return out;
}

/** Resolves with { readable, writable }, a datagram per chunk; rejects if `wisp` doesn't take it. */
export function openLine(wisp, host, port, Socket = WebSocket) {
  return new Promise((resolve, reject) => {
    const ws = new Socket(wisp);
    ws.binaryType = "arraybuffer";
    let incoming = null;
    const close = () => {
      if (ws.readyState === 1) ws.send(packet(CLOSE, Uint8Array.of(2)));
      ws.close();
    };
    const end = () => {
      clearTimeout(timer);
      reject(new Error("no line of its own"));
      try {
        incoming?.close();
      } catch {} // closed already
      incoming = null;
    };
    const timer = setTimeout(() => (ws.close(), end()), OPEN_TIMEOUT);
    ws.onclose = ws.onerror = end;

    const start = () => {
      clearTimeout(timer);
      const name = new TextEncoder().encode(host);
      const to = new Uint8Array(3 + name.byteLength);
      to[0] = UDP;
      new DataView(to.buffer).setUint16(1, port, true);
      to.set(name, 3);
      ws.send(packet(CONNECT, to));
      const readable = new ReadableStream({ start: (controller) => void (incoming = controller), cancel: close }, { highWaterMark: KEEP });
      const writable = new WritableStream({
        write(data) {
          if (ws.readyState !== 1) throw new Error("the line is closed");
          if (ws.bufferedAmount < SEND_AHEAD) ws.send(packet(DATA, data));
        },
        close,
        abort: close,
      });
      resolve({ readable, writable });
    };
    ws.onmessage = ({ data }) => {
      const type = typeof data === "string" ? 0 : new Uint8Array(data, 0, 1)[0];
      if (incoming) {
        if (type === DATA && incoming.desiredSize > 0) incoming.enqueue(new Uint8Array(data, 5));
        else if (type === CLOSE) ws.close(), end();
      } else if (type === CONTINUE) start(); // the server's greeting
      else ws.close(), end(); // it speaks something else
    };
  });
}
