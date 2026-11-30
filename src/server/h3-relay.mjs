// The WebTransport relay over HTTP/3 (UDP), so games' datagrams stay datagrams end to end.
//
// webtransport-relay.mjs speaks to the page over a WebSocket: TCP, so one lost packet holds up every
// packet behind it, which games feel as stutter. Here the page reaches the same relay over its own
// WebTransport: one reliable stream carries the relay's frames, and datagrams travel as QUIC
// datagrams. The page falls back to the WebSocket when UDP can't get through (webtransport-shim.js).
//
// Each session looks like a WebSocket to the relay (H3Channel below), so both paths share all of it.
//
// Settings (environment):
//   SHADOW_H3=off                 turn it off
//   SHADOW_H3_DEBUG=1             log each session
//   SHADOW_H3_PORT                UDP port to listen on (default: the HTTP port; UDP and TCP don't clash)
//   SHADOW_H3_PUBLIC_PORT         the port browsers dial, if a firewall/NAT maps it (default: SHADOW_H3_PORT)
//   SHADOW_H3_CERT, SHADOW_H3_KEY PEM files of a real certificate for the site's hostname. Without
//                                 them a self-signed ECDSA certificate is made (needs `openssl`), valid
//                                 13 days and renewed every 12: browsers accept those by hash.
import { EventEmitter } from "node:events";
import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const H3_PATH = "/relay";
const T_DATAGRAM = 0x01; // page -> relay (webtransport-relay.mjs T)
const T_S_DATAGRAM = 0x11; // relay -> page

/** A self-signed certificate browsers take with serverCertificateHashes (ECDSA P-256, < 14 days). */
function selfSigned() {
  const dir = mkdtempSync(join(tmpdir(), "shadow-h3-"));
  try {
    execFileSync("openssl", ["req", "-new", "-x509", "-nodes", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "13", "-subj", "/CN=shadow-relay"], { stdio: "ignore", timeout: 15_000 });
    return { cert: readFileSync(join(dir, "cert.pem"), "utf8"), key: readFileSync(join(dir, "key.pem"), "utf8"), selfSigned: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const hashOf = (pem) => createHash("sha256").update(new X509Certificate(pem).raw).digest("base64");

/**
 * One HTTP/3 session as the relay's WebSocket: send(frame), on("message", (data, binary)),
 * once(...), on("close"), close(), readyState/OPEN, bufferedAmount. Frames on the stream are
 * u32-BE-length-prefixed; the first is the page's JSON request (a text message to the relay).
 */
class H3Channel extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;

  constructor(session, stream) {
    super();
    this.session = session;
    this.writer = stream.writable.getWriter();
    this.datagrams = session.datagrams.writable.getWriter();
    this.maxDatagram = () => session.datagrams.maxDatagramSize ?? 1024;
    session.closed.then(() => this.#closed(), () => this.#closed());
    this.#readStream(stream.readable).catch(() => this.close());
    this.#readDatagrams().catch(() => {});
  }

  async #readStream(readable) {
    const reader = readable.getReader();
    let buf = Buffer.alloc(0);
    let first = true;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = buf.length ? Buffer.concat([buf, value]) : Buffer.from(value);
      while (buf.length >= 4) {
        const n = buf.readUInt32BE(0);
        if (n > 1 << 20) return this.close();
        if (buf.length < 4 + n) break;
        const frame = buf.subarray(4, 4 + n);
        buf = buf.subarray(4 + n);
        this.emit("message", first ? frame.toString() : frame, !first);
        first = false;
      }
    }
    this.close();
  }

  async #readDatagrams() {
    const reader = this.session.datagrams.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength < 1 || value[0] !== T_DATAGRAM) continue;
      // Back to the relay's own frame shape: [type][u32 id][payload].
      const frame = Buffer.allocUnsafe(4 + value.byteLength);
      frame[0] = T_DATAGRAM;
      frame.writeUInt32BE(0, 1);
      frame.set(value.subarray(1), 5);
      this.emit("message", frame, true);
    }
  }

  send(frame) {
    if (this.readyState !== 1) return;
    if (frame[0] === T_S_DATAGRAM && frame.length - 4 <= this.maxDatagram()) {
      // Unreliable and unordered, as the game meant it. [type][payload]: the id isn't needed.
      const dg = Buffer.allocUnsafe(frame.length - 4);
      dg[0] = T_S_DATAGRAM;
      frame.copy(dg, 1, 5);
      this.datagrams.write(dg).catch(() => {});
      return;
    }
    const out = Buffer.allocUnsafe(4 + frame.length);
    out.writeUInt32BE(frame.length, 0);
    frame.copy(out, 4);
    this.bufferedAmount += out.length;
    this.writer.write(out).then(
      () => (this.bufferedAmount -= out.length),
      () => this.close(),
    );
  }

  close() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.writer.close().catch(() => {});
    setTimeout(() => {
      try {
        this.session.close();
      } catch {}
    }, 50);
    this.#closed();
  }

  #closed() {
    this.readyState = 3;
    if (this.done) return;
    this.done = true;
    this.emit("close");
  }
}

/**
 * Starts the HTTP/3 side of the relay. `relay`: what createWebTransportRelay returned. Resolves with
 * { info() } (port and certificate hashes for /v1/api/relay-h3), or null when it can't run.
 */
export async function startH3Relay({ relay, port, host = "0.0.0.0" }) {
  if (process.env.SHADOW_H3 === "off") return null;
  const listenPort = Number(process.env.SHADOW_H3_PORT) || port;
  const publicPort = Number(process.env.SHADOW_H3_PUBLIC_PORT) || listenPort;

  let creds;
  try {
    creds = process.env.SHADOW_H3_CERT
      ? { cert: readFileSync(process.env.SHADOW_H3_CERT, "utf8"), key: readFileSync(process.env.SHADOW_H3_KEY, "utf8"), selfSigned: false }
      : selfSigned();
  } catch (e) {
    console.warn(`[h3-relay] off: no certificate (${process.env.SHADOW_H3_CERT ? e.message : "set SHADOW_H3_CERT/SHADOW_H3_KEY or install openssl"})`);
    return null;
  }

  let server;
  try {
    const lib = await import("@fails-components/webtransport");
    await lib.quicheLoaded;
    server = new lib.Http3Server({ port: listenPort, host, secret: randomBytes(24).toString("hex"), cert: creds.cert, privKey: creds.key });
    server.startServer();
    await Promise.race([server.ready, new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), 10_000))]);
  } catch (e) {
    console.warn(`[h3-relay] off: couldn't listen on UDP ${listenPort} (${e?.message ?? e})`);
    return null;
  }

  let hashes = creds.selfSigned ? [hashOf(creds.cert)] : [];
  if (creds.selfSigned) {
    // Browsers only take hashed certificates valid under 14 days: a new one every 12.
    setInterval(() => {
      try {
        const next = selfSigned();
        server.updateCert(next.cert, next.key);
        hashes = [hashOf(next.cert)];
      } catch (e) {
        console.warn("[h3-relay] couldn't renew the certificate:", e.message);
      }
    }, 12 * 24 * 60 * 60_000).unref();
  }

  (async () => {
    const sessions = server.sessionStream(H3_PATH).getReader();
    for (;;) {
      const { value: session, done } = await sessions.read();
      if (done) break;
      accept(session).catch(() => {
        try {
          session.close();
        } catch {}
      });
    }
  })().catch((e) => console.error("[h3-relay]", e.message));

  async function accept(session) {
    session.closed.catch(() => {});
    await session.ready;
    // The page opens one bidirectional stream first: the relay's frames.
    const streams = session.incomingBidirectionalStreams.getReader();
    const first = await Promise.race([streams.read(), new Promise((resolve) => setTimeout(() => resolve({ done: true }), 10_000))]);
    streams.releaseLock();
    if (first.done) return session.close();
    const ip = String(session.peerAddress ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "") || "h3";
    if (process.env.SHADOW_H3_DEBUG === "1") console.log(`[h3-relay] session from ${ip}`);
    if (!relay.acceptChannel(new H3Channel(session, first.value), ip)) session.close({ closeCode: 429, reason: "Too many sessions" });
  }

  console.log(`[h3-relay] WebTransport relay on UDP ${listenPort}${publicPort !== listenPort ? ` (browsers dial ${publicPort})` : ""}`);
  return { info: () => ({ port: publicPort, path: H3_PATH, hashes }) };
}
