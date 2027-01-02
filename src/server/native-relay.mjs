// The fallback for desktop join (src/client/roblox-join.js), where the browser couldn't reach the game's
// WebTransport gateway: carries the session over a WebSocket to the address the desktop app uses
// (native-bridge.mjs). Everything else runs in the browser over Wisp.
//
// This end terminates the game's encryption, so the server handles these sessions' traffic in the
// clear. It gets the join script, never the account's cookies, and stores or logs neither.
//
// Wire format: src/client/relay-session.js.
import { WebSocketServer } from "ws";
import { isIP } from "node:net";
import { nativeBridgeAvailable, nativeSessions, startNativeBridge } from "./native-bridge.mjs";
import { privateAddress } from "./subresource-fallback.mjs";
import { T } from "../client/relay-session.js";

const MAX_FRAME = 256 * 1024;
const MAX_JOIN = 64 * 1024;

const codeAndReason = (code, reason) => {
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32BE(code >>> 0, 0);
  return Buffer.concat([head, Buffer.from(reason)]);
};

/**
 * Returns `handle(req, socket, head)` for the server's "upgrade" event on the relay path.
 *
 * Options: allowed(req) (may this visitor use it), perIp (sessions open at once per client IP),
 * perMinute (new ones), max (sessions in total: each is a Python process), ipOf(req).
 */
export function createNativeRelay({ allowed = () => true, perIp = 4, perMinute = 20, max = Number(process.env.SHADOW_NATIVE_MAX) || 40, ipOf = (req) => req.socket.remoteAddress } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  const open = new Map(); // ip -> count
  const recent = new Map(); // ip -> [timestamps]
  setInterval(() => {
    const now = Date.now();
    for (const [ip, times] of recent) if (times.every((t) => now - t >= 60_000)) recent.delete(ip);
  }, 60_000).unref();

  function admit(ip) {
    const now = Date.now();
    const times = (recent.get(ip) ?? []).filter((t) => now - t < 60_000);
    if ((open.get(ip) ?? 0) >= perIp || times.length >= perMinute) return false;
    recent.set(ip, [...times, now]);
    open.set(ip, (open.get(ip) ?? 0) + 1);
    return true;
  }
  function release(ip) {
    const left = (open.get(ip) ?? 1) - 1;
    if (left > 0) open.set(ip, left);
    else open.delete(ip);
  }

  return async function handle(req, socket, head) {
    const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    // Only Shadow's own pages: a WebSocket from another site would carry this site's cookies.
    let origin = null;
    try {
      origin = new URL(req.headers.origin).host;
    } catch {}
    if (origin !== req.headers.host) return refuse("403 Forbidden");
    if (!(await Promise.resolve(allowed(req)).catch(() => false))) return refuse("403 Forbidden");
    if (socket.destroyed) return;
    const ip = ipOf(req);
    if (!admit(ip)) return refuse("429 Too Many Requests");
    let held = true;
    const done = () => {
      if (held) release(ip);
      held = false;
    };
    socket.once("close", done);
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      session(ws);
    });
  };

  async function session(ws) {
    const send = (type, id, payload) => {
      if (ws.readyState !== ws.OPEN) return;
      const out = Buffer.allocUnsafe(5 + (payload?.length ?? 0));
      out[0] = type;
      out.writeUInt32BE(id >>> 0, 1);
      if (payload) out.set(payload, 5);
      ws.send(out);
    };
    const fail = (reason) => {
      send(T.FAILED, 0, Buffer.from(reason));
      ws.close(1000);
    };

    const first = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 10_000);
      ws.once("message", (data, binary) => {
        clearTimeout(timer);
        resolve(binary || data.length > MAX_JOIN ? null : String(data));
      });
      ws.once("close", () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
    let url, joinScript;
    try {
      const request = JSON.parse(first);
      url = new URL(request.url);
      joinScript = request.joinScript;
    } catch {}
    if (url?.protocol !== "https:" || !/\.qdmux\.roblox\.com$/i.test(url.hostname) || !joinScript || typeof joinScript !== "object") return fail("Bad desktop join");
    // The bridge dials the join script's address: only a public IP, or a crafted script reaches the LAN.
    const address = String(joinScript.UdmuxEndpoints?.[0]?.Address);
    if (!isIP(address) || privateAddress(address)) return fail("That address isn't allowed");
    if (!(await nativeBridgeAvailable())) return fail("Desktop join isn't available on this server");
    if (nativeSessions() >= max) return fail("Too many desktop sessions on this server; try again soon");
    if (ws.readyState !== ws.OPEN) return;

    // Stream ids: the page's own are even and pass through (bit 31 marks unidirectional ones for the
    // bridge); the bridge's count from 0x40000000 and get odd ids here.
    const uni = new Set();
    const fromBridge = new Map(); // bridge sid -> page id
    const toBridge = new Map(); // and back
    let nextServerId = 1;
    let ready = false;
    let closed = false;
    const sidOf = (id) => (id % 2 === 0 ? ((id & 0x3fffffff) | (uni.has(id) ? 0x80000000 : 0)) >>> 0 : toBridge.get(id));
    const toBridgeFrame = (type, sid, data) => {
      const head = Buffer.allocUnsafe(5);
      head[0] = type;
      head.writeUInt32LE(sid, 1);
      return data?.length ? Buffer.concat([head, data]) : head;
    };

    const bridge = startNativeBridge({
      joinScript,
      path: url.pathname + url.search,
      onExit: () => {
        clearTimeout(connectTimer);
        if (closed) return;
        closed = true;
        if (ready) send(T.CLOSED, 0, codeAndReason(0, "Game session ended"));
        else send(T.FAILED, 0, Buffer.from("Couldn't reach the game server"));
        setTimeout(() => ws.close(1000), 50);
      },
      onFrame: (f) => {
        const type = f[0];
        if (type === 4) {
          ready = true;
          clearTimeout(connectTimer);
          const size = Buffer.allocUnsafe(4);
          size.writeUInt32BE(1200, 0);
          return send(T.READY, 0, size);
        }
        if (type === 5) return bridge.close();
        if (type === 0) {
          if (ws.bufferedAmount < 1 << 20) send(T.S_DATAGRAM, 0, f.subarray(1)); // unreliable: drop, don't queue
          return;
        }
        if (f.length < 5) return;
        const sid = f.readUInt32LE(1);
        if (type === 2) {
          const id = nextServerId;
          nextServerId += 2;
          fromBridge.set(sid, id);
          toBridge.set(id, sid);
          return send(f[5] ? T.S_UNI_OPEN : T.S_BIDI_OPEN, id);
        }
        const own = sid & 0x7fffffff;
        const id = own >= 0x40000000 ? fromBridge.get(own) : own;
        if (id === undefined) return;
        if (type === 1) send(T.S_STREAM_DATA, id, f.subarray(5));
        else if (type === 3) send(T.S_STREAM_FIN, id);
      },
    });
    // quic_bridge.py keeps retrying an unreachable server without saying so: give up after 20 s.
    const connectTimer = setTimeout(() => ready || bridge.close(), 20_000);

    ws.on("message", (data, binary) => {
      if (!binary || data.length < 5) return;
      const type = data[0];
      const id = data.readUInt32BE(1);
      if (type === T.DATAGRAM) return bridge.send(Buffer.concat([Buffer.from([0]), data.subarray(5)]));
      if (type === T.UNI_OPEN) return void uni.add(id);
      if (type === T.BIDI_OPEN) return;
      if (type === T.CLOSE) return bridge.close();
      const sid = sidOf(id);
      if (sid === undefined) return;
      if (type === T.STREAM_DATA) bridge.send(toBridgeFrame(1, sid, data.subarray(5)));
      else if (type === T.STREAM_FIN || type === T.STREAM_RESET) bridge.send(toBridgeFrame(3, sid));
    });
    ws.on("close", () => {
      closed = true;
      clearTimeout(connectTimer);
      bridge.close();
    });
  }
}
