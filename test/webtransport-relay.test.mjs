// The WebTransport relay (src/server/webtransport-relay.mjs) against a local HTTP/3 echo server.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import WebSocket from "ws";
import { createWebTransportRelay, T } from "../src/server/webtransport-relay.mjs";

let lib;
try {
  lib = await import("@fails-components/webtransport");
  await lib.quicheLoaded;
} catch {
  lib = null; // optional dependency missing: nothing to test
}
// Made fresh each run: a certificate that can be pinned may be valid for 14 days at most.
let pem = "";
try {
  pem = execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "10",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost", "-keyout", "-", "-out", "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
} catch {}
const [keyPem, certPem] = ["PRIVATE KEY", "CERTIFICATE"].map((name) => new RegExp(`-----BEGIN ${name}-----[^]+?-----END ${name}-----\\n?`).exec(pem)?.[0]);
const skip = !lib ? "@fails-components/webtransport isn't installed" : !certPem || !keyPem ? "openssl isn't installed" : false;
const pin = certPem && createHash("sha256").update(new X509Certificate(certPem).raw).digest("base64");
const PORT = 47433;

async function echoServer() {
  const server = new lib.Http3Server({ port: PORT, host: "127.0.0.1", secret: "test", cert: certPem, privKey: keyPem });
  server.startServer();
  await server.ready;
  (async () => {
    const sessions = server.sessionStream("/echo").getReader();
    for (;;) {
      const { value: s, done } = await sessions.read();
      if (done) break;
      s.ready.then(async () => {
        const r = s.datagrams.readable.getReader();
        const w = s.datagrams.writable.getWriter();
        for (;;) {
          const { value, done } = await r.read();
          if (done) break;
          await w.write(value);
        }
      }).catch(() => {});
    }
  })();
  return server;
}

async function relayHost(options) {
  const handle = createWebTransportRelay(options);
  const http = createServer();
  http.on("upgrade", (req, socket, head) => handle(req, socket, head));
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  return { http, url: `ws://127.0.0.1:${http.address().port}/wisp/wt` };
}

/** Opens a relayed session; resolves with the first frame type the relay answers. */
function open(url, target, hashes) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("open", () => ws.send(JSON.stringify({ url: target, hashes })));
    ws.on("message", (data) => {
      const type = data[0];
      if (type === T.READY) {
        // and one datagram round trip
        const out = Buffer.from([T.DATAGRAM, 0, 0, 0, 0, 4, 2]);
        ws.send(out);
        ws.on("message", (echo) => echo[0] === T.S_DATAGRAM && (ws.close(), resolve({ ready: true, echo: [...echo.subarray(5)] })));
      } else if (type === T.FAILED) {
        ws.close();
        resolve({ failed: data.subarray(5).toString() });
      }
    });
    ws.on("error", () => resolve({ error: true }));
  });
}

test("relay: carries a pinned session; refuses a wrong pin, private targets and too many sessions", { skip }, async () => {
  const echo = await echoServer();
  const open1 = await relayHost({ allowPrivate: true });
  const closed = await relayHost({ allowPrivate: false });
  const tight = await relayHost({ allowPrivate: true, perIp: 1 });
  try {
    const target = `https://127.0.0.1:${PORT}/echo`;
    assert.deepEqual(await open(open1.url, target, [pin]), { ready: true, echo: [4, 2] }, "pinned session works end to end");
    const wrong = await open(open1.url, target, [Buffer.alloc(32).toString("base64")]);
    assert.ok(wrong.failed, "a wrong certificate pin is refused upstream too");
    const priv = await open(closed.url, target, [pin]);
    assert.match(priv.failed ?? "", /isn't allowed/, "private addresses are refused by default");
    const bad = await open(open1.url, "http://127.0.0.1/", []);
    assert.match(bad.failed ?? "", /https/, "only https: targets");
    // perIp: 1 — a second concurrent session from the same address is turned away.
    const first = new WebSocket(tight.url);
    await new Promise((r) => first.on("open", r));
    const second = await open(tight.url, target, [pin]);
    assert.equal(second.status, 429);
    first.close();
  } finally {
    for (const h of [open1, closed, tight]) h.http.close();
    echo.stopServer();
  }
});
