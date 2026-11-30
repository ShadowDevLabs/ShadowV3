// WebTransport for proxied pages, when the page can't reach the server itself.
//
// Scramjet proxies fetch and WebSocket, not WebTransport, so a proxied page's `new WebTransport(url)`
// goes straight from the browser to the real host. That works unless a network filter blocks the
// host; then public/assets/js/webtransport-shim.js carries the same session over a WebSocket to here,
// and this opens the real WebTransport (HTTP/3 over QUIC) upstream and passes everything through
// as-is: datagrams, unidirectional and bidirectional streams. Certificate pins the page asked for
// (serverCertificateHashes) are enforced upstream exactly as the browser would.
//
// Unlike Wisp, this terminates QUIC: the relay sees the session's bytes (TLS to the real host is
// between this server and that host). It never sees the page's cookies; those stay in the browser.
//
// Wire format, one binary WebSocket message per frame: [type u8][stream id u32 BE][payload].
// The first client message is text JSON: {url, hashes?: [base64 sha-256]}.
import { WebSocketServer } from "ws";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** Frame types. Client→server below 0x10, server→client from 0x10. */
export const T = {
  // client → server
  DATAGRAM: 0x01,
  UNI_OPEN: 0x02, // id: client-chosen, even
  BIDI_OPEN: 0x03,
  STREAM_DATA: 0x04,
  STREAM_FIN: 0x05,
  STREAM_RESET: 0x06, // payload: u32 error code
  STREAM_STOP: 0x07, // stop reading an incoming stream; payload: u32 code
  CLOSE: 0x08, // payload: u32 code + utf8 reason
  // server → client
  READY: 0x10, // payload: u32 maxDatagramSize
  S_DATAGRAM: 0x11,
  S_UNI_OPEN: 0x12, // id: server-chosen, odd
  S_BIDI_OPEN: 0x13,
  S_STREAM_DATA: 0x14,
  S_STREAM_FIN: 0x15,
  S_STREAM_RESET: 0x16,
  CLOSED: 0x17, // payload: u32 code + utf8 reason (a clean close)
  FAILED: 0x18, // payload: utf8 reason (handshake or session error)
};

const MAX_FRAME = 256 * 1024;
const MAX_DATAGRAM = 1500;

let WebTransportClient; // @fails-components/webtransport, loaded on first use (native addon)
async function client() {
  if (WebTransportClient === undefined) {
    try {
      const lib = await import("@fails-components/webtransport");
      await lib.quicheLoaded; // the HTTP/3 backend loads lazily; a client alone never triggers it
      WebTransportClient = lib.WebTransport;
    } catch (e) {
      console.error("[wt-relay] WebTransport client unavailable:", e.message);
      WebTransportClient = null;
    }
  }
  return WebTransportClient;
}

function frame(type, id, payload) {
  const body = payload ? new Uint8Array(payload.buffer ?? payload, payload.byteOffset ?? 0, payload.byteLength ?? payload.length) : null;
  const out = Buffer.allocUnsafe(5 + (body?.byteLength ?? 0));
  out[0] = type;
  out.writeUInt32BE(id >>> 0, 1);
  if (body) out.set(body, 5);
  return out;
}
const codeAndReason = (code, reason = "") => {
  const text = Buffer.from(String(reason).slice(0, 120));
  const out = Buffer.allocUnsafe(4 + text.length);
  out.writeUInt32BE(code >>> 0, 0);
  text.copy(out, 4);
  return out;
};

// Same rule as Wisp's: no private, loopback, link-local or reserved targets.
export function privateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

/**
 * Accepts relay WebSocket upgrades. Returns `handle(req, socket, head)`; call it from the server's
 * "upgrade" handler for the relay path.
 *
 * Options: allowPrivate (tests, local dev), perIp (concurrent sessions per client IP), perMinute
 * (new sessions per IP per minute), max (sessions in total), ipOf(req).
 */
export function createWebTransportRelay({ allowPrivate = false, perIp = 4, perMinute = 20, max = 2000, ipOf = (req) => req.socket.remoteAddress } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME + 5, perMessageDeflate: false });
  const open = new Map(); // ip -> count
  const recent = new Map(); // ip -> [timestamps]
  let total = 0;

  function admit(ip) {
    const now = Date.now();
    const times = (recent.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (total >= max || (open.get(ip) ?? 0) >= perIp || times.length >= perMinute) return false;
    times.push(now);
    recent.set(ip, times);
    open.set(ip, (open.get(ip) ?? 0) + 1);
    total++;
    return true;
  }
  function release(ip) {
    total--;
    const n = (open.get(ip) ?? 1) - 1;
    if (n <= 0) open.delete(ip);
    else open.set(ip, n);
  }
  setInterval(() => {
    const now = Date.now();
    for (const [ip, times] of recent) if (times.every((t) => now - t >= 60_000)) recent.delete(ip);
  }, 60_000).unref();

  function handle(req, socket, head) {
    const ip = ipOf(req);
    if (!admit(ip)) {
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let released = false;
      const done = () => {
        if (!released) release(ip);
        released = true;
      };
      ws.on("close", done);
      session(ws).catch((e) => {
        console.error("[wt-relay]", e.message);
        try {
          ws.close(1011);
        } catch {}
      });
    });
  }

  async function session(ws) {
    const send = (type, id, payload) => {
      if (ws.readyState === ws.OPEN) ws.send(frame(type, id, payload));
    };
    const fail = (reason) => {
      send(T.FAILED, 0, Buffer.from(String(reason).slice(0, 200)));
      ws.close(1000);
    };

    // 1. The target, as the page asked for it.
    const first = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 10_000);
      ws.once("message", (data, binary) => {
        clearTimeout(timer);
        resolve(binary ? null : String(data));
      });
      ws.once("close", () => resolve(null));
    });
    let request;
    try {
      request = JSON.parse(first);
    } catch {
      return fail("Bad request");
    }
    let url;
    try {
      url = new URL(request.url);
      if (url.protocol !== "https:") throw 0;
    } catch {
      return fail("WebTransport URLs must be https:");
    }
    const hashes = Array.isArray(request.hashes) ? request.hashes.slice(0, 4).map((h) => Buffer.from(String(h), "base64")).filter((h) => h.length === 32) : [];

    if (!allowPrivate) {
      const host = url.hostname.replace(/^\[|\]$/g, "");
      let addresses;
      try {
        addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
      } catch {
        return fail("Host not found");
      }
      if (!addresses.length || addresses.some(privateAddress)) return fail("That address isn't allowed");
    }

    const WT = await client();
    if (!WT) return fail("WebTransport relay unavailable on this server");

    // 2. The real session.
    let wt;
    try {
      wt = new WT(url.href, hashes.length ? { serverCertificateHashes: hashes.map((value) => ({ algorithm: "sha-256", value })) } : {});
      // A failed handshake rejects `closed` too: unhandled, that would crash the server process.
      wt.closed.catch(() => {});
      wt.ready.catch(() => {});
      await Promise.race([wt.ready, new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out")), 15_000))]);
    } catch (e) {
      try {
        wt?.close();
      } catch {}
      return fail(e?.message || "Couldn't connect");
    }

    const maxDatagram = Math.min(wt.datagrams?.maxDatagramSize ?? 1200, MAX_DATAGRAM);
    const size = Buffer.allocUnsafe(4);
    size.writeUInt32BE(maxDatagram, 0);
    send(T.READY, 0, size);

    const writers = new Map(); // id -> WritableStreamDefaultWriter (towards the real host)
    const readers = new Map(); // id -> ReadableStreamDefaultReader (from the real host)
    let nextServerId = 1; // odd: opened by the real host
    let closing = false;

    // Datagrams: unreliable both ways, so if the page can't keep up they're dropped, never queued.
    const datagramWriter = (wt.datagrams.createWritable?.() ?? wt.datagrams.writable).getWriter();
    (async () => {
      const reader = wt.datagrams.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (ws.bufferedAmount < 1 << 20) send(T.S_DATAGRAM, 0, value);
      }
    })().catch(() => {});

    // Streams from the real host to the page. Backpressure: wait for the WebSocket to drain.
    const pump = async (id, readable) => {
      const reader = readable.getReader();
      readers.set(id, reader);
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (let at = 0; at < value.byteLength; at += MAX_FRAME) send(T.S_STREAM_DATA, id, value.subarray(at, at + MAX_FRAME));
          while (ws.bufferedAmount > 4 << 20 && ws.readyState === ws.OPEN) await new Promise((r) => setTimeout(r, 10));
        }
        send(T.S_STREAM_FIN, id);
      } catch (e) {
        send(T.S_STREAM_RESET, id, codeAndReason(e?.streamErrorCode ?? 0));
      } finally {
        readers.delete(id);
      }
    };
    (async () => {
      const incoming = wt.incomingUnidirectionalStreams.getReader();
      for (;;) {
        const { value, done } = await incoming.read();
        if (done) break;
        const id = nextServerId;
        nextServerId += 2;
        send(T.S_UNI_OPEN, id);
        pump(id, value);
      }
    })().catch(() => {});
    (async () => {
      const incoming = wt.incomingBidirectionalStreams.getReader();
      for (;;) {
        const { value, done } = await incoming.read();
        if (done) break;
        const id = nextServerId;
        nextServerId += 2;
        writers.set(id, value.writable.getWriter());
        send(T.S_BIDI_OPEN, id);
        pump(id, value.readable);
      }
    })().catch(() => {});

    const shutdown = (code = 0, reason = "") => {
      if (closing) return;
      closing = true;
      send(T.CLOSED, 0, codeAndReason(code, reason));
      try {
        wt.close({ closeCode: code, reason });
      } catch {}
      setTimeout(() => ws.close(1000), 50);
    };
    wt.closed.then(
      (info) => shutdown(info?.closeCode ?? 0, info?.reason ?? ""),
      (e) => {
        if (!closing) fail(e?.message || "Connection lost");
        closing = true;
      },
    );

    // Pages' frames towards the real host, in order.
    let queue = Promise.resolve();
    ws.on("message", (data, binary) => {
      if (!binary || data.length < 5) return;
      const type = data[0];
      const id = data.readUInt32BE(1);
      const payload = data.subarray(5);
      queue = queue.then(async () => {
        try {
          if (type === T.DATAGRAM) {
            if (payload.length <= maxDatagram) datagramWriter.write(new Uint8Array(payload)).catch(() => {}); // never await: unreliable
          } else if (type === T.UNI_OPEN) {
            if (id % 2 !== 0 || writers.has(id)) return;
            writers.set(id, (await wt.createUnidirectionalStream()).getWriter());
          } else if (type === T.BIDI_OPEN) {
            if (id % 2 !== 0 || writers.has(id)) return;
            const stream = await wt.createBidirectionalStream();
            writers.set(id, stream.writable.getWriter());
            pump(id, stream.readable);
          } else if (type === T.STREAM_DATA) {
            await writers.get(id)?.write(new Uint8Array(payload));
          } else if (type === T.STREAM_FIN) {
            const writer = writers.get(id);
            writers.delete(id);
            await writer?.close();
          } else if (type === T.STREAM_RESET) {
            const writer = writers.get(id);
            writers.delete(id);
            await writer?.abort(payload.length >= 4 ? payload.readUInt32BE(0) : 0);
          } else if (type === T.STREAM_STOP) {
            await readers.get(id)?.cancel(payload.length >= 4 ? payload.readUInt32BE(0) : 0);
          } else if (type === T.CLOSE) {
            shutdown(payload.length >= 4 ? payload.readUInt32BE(0) : 0, payload.subarray(4).toString());
          }
        } catch {
          // One stream failing doesn't end the session; the page sees it on that stream.
          if (type === T.STREAM_DATA || type === T.STREAM_FIN) {
            writers.delete(id);
            send(T.S_STREAM_RESET, id, codeAndReason(0));
          }
        }
      });
    });
    ws.on("close", () => {
      if (!closing) {
        closing = true;
        try {
          wt.close();
        } catch {}
      }
    });
  }

  return handle;
}
