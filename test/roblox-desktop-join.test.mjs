// Desktop join: the request shaping in public/assets/js/roblox-join.js and the relay's hand-off to
// the native bridge (src/server/webtransport-relay.mjs + native-bridge.mjs), with a stand-in bridge.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync, chmodSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const join_ = await import("../public/assets/js/roblox-join.js");

const joinScript = () => ({
  UdmuxEndpoints: [{ Address: "128.116.1.2", Port: 443 }],
  MachineAddress: "10.0.0.5",
  NetStackPort: 53640,
  NetStackTokenValue: Buffer.from("0123456789abcdef").toString("base64"),
  gameFqdn: null,
  ServerConnections: [{ Address: "10.0.0.5", Port: 53640 }],
});

test("the qdmux name follows the native client's grammar", () => {
  assert.equal(join_.qdmuxName(joinScript()), "30313233343536373839616263646566-0a000005-d188.80740102.qdmux.roblox.com");
});

test("a refused web join goes again in the launcher's shape, and the server name is filled in", async () => {
  const sent = [];
  const client = {
    async fetch(url, init) {
      sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      const desktop = init.headers.some(([n, v]) => n === "user-agent" && v === "Roblox/WinInet");
      if (desktop && !init.headers.some(([n]) => n === "x-csrf-token")) {
        return new Response("", { status: 403, headers: { "x-csrf-token": "tok" } });
      }
      const body = desktop ? { status: 2, joinScript: joinScript() } : { status: 12, message: "playtest only" };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  const init = { method: "POST", headers: [["cookie", ".ROBLOSECURITY=x"], ["user-agent", "Chrome"], ["rbx-user-agent", "Roblox/Web"]], body: JSON.stringify({ placeId: 1818, gameJoinAttemptId: "a" }) };
  const res = await join_.robloxRequest(client, new URL("https://gamejoin.roblox.com/v1/join-game"), init);
  const out = await res.json();

  assert.equal(sent.length, 3, "web, desktop, desktop again with the CSRF token");
  assert.deepEqual(sent[0].body, { placeId: 1818, gameJoinAttemptId: "a" }, "the engine's own request goes first, untouched");
  const desktop = sent[2];
  const h = Object.fromEntries(desktop.headers);
  assert.equal(h["user-agent"], "Roblox/WinInet");
  assert.equal(h.origin, "https://www.roblox.com");
  assert.equal(h["x-csrf-token"], "tok");
  assert.equal(h.cookie, ".ROBLOSECURITY=x", "the page's cookies ride along");
  assert.equal(h["rbx-user-agent"], undefined);
  assert.equal(desktop.body.joinAttemptOrigin, "PlayButton");
  assert.equal(desktop.body.gameJoinAttemptId, "a");

  const name = join_.qdmuxName(joinScript());
  assert.equal(out.joinScript.gameFqdn, name, "the engine gets the server's name");
  const kept = join_.nativeJoinFor(`https://${name}:443/wt?X-Rbx-Capabilities=00`);
  assert.equal(kept.gameFqdn, null, "the bridge gets the unmodified script");
  assert.equal(join_.nativeJoinFor("https://example.com/wt"), null);
  assert.equal(join_.nativeJoinFor("https://ffff-0a000005-d188.80740102.qdmux.roblox.com/wt").gameFqdn, null, "an engine-built name finds the newest join");
});

test("an admitted web join is passed through as it is", async () => {
  let calls = 0;
  const client = { fetch: async () => (calls++, new Response(JSON.stringify({ status: 2, joinScript: { gameFqdn: "x.roblox.com" } }), { status: 200 })) };
  const res = await join_.robloxRequest(client, new URL("https://gamejoin.roblox.com/v1/join-game"), { method: "POST", headers: [], body: '{"placeId":5}' });
  assert.equal(calls, 1);
  assert.equal((await res.json()).joinScript.gameFqdn, "x.roblox.com");
  assert.equal(await join_.robloxRequest(client, new URL("https://www.roblox.com/home"), { method: "GET", headers: [] }), null);
});

test("client settings get the native transport flags", () => {
  const out = JSON.parse(join_.prepareClientSettings('{"applicationSettings":{"Other":"1"}}'));
  assert.equal(out.applicationSettings.FFlagUseRbxTransportClient3, "True");
  assert.equal(out.applicationSettings.Other, "1");
});

// A stand-in for `python3 quic_bridge.py`: answers `-c import aioquic`, says ready, echoes datagrams
// and stream data back on the same stream, and opens one stream of its own.
function fakeBridge() {
  const dir = mkdtempSync(join(tmpdir(), "bridge-"));
  const file = join(dir, "python3");
  writeFileSync(
    file,
    `#!/usr/bin/env node
if (process.argv.includes("-c")) process.exit(0);
// native_bridge_boot.py's handshake: one length-prefixed JSON frame of settings, then bridge frames.
const out = (b) => { const h = Buffer.alloc(4); h.writeUInt32LE(b.length); process.stdout.write(Buffer.concat([h, b])); };
let settings = null;
let buf = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
    const f = buf.subarray(4, 4 + buf.readUInt32LE(0)); buf = buf.subarray(4 + f.length);
    if (settings) { out(f); continue; }
    settings = JSON.parse(f);
    const js = JSON.parse(settings.JOIN_SCRIPT);
    out(Buffer.from([4]));
    const sid = Buffer.alloc(4); sid.writeUInt32LE(0x40000000);
    out(Buffer.concat([Buffer.from([2]), sid, Buffer.from([1])]));
    out(Buffer.concat([Buffer.from([1]), sid, Buffer.from(settings.WT_PATH + "|" + js.UdmuxEndpoints[0].Address)]));
  }
});
`,
  );
  chmodSync(file, 0o755);
  return file;
}

// The stand-in is a #! script, which Windows can't run, so there the bridge reads as unavailable.
test("the relay hands desktop-joined sessions to the bridge and translates its frames", { skip: process.platform === "win32" && "the stand-in bridge is a #! script" }, async () => {
  process.env.PYTHON = fakeBridge();
  const { createWebTransportRelay, T } = await import(`../src/server/webtransport-relay.mjs?native=${Date.now()}`);
  const relay = createWebTransportRelay({ allowPrivate: false });
  const server = createServer();
  server.on("upgrade", relay);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `ws://127.0.0.1:${server.address().port}/`;
  const name = join_.qdmuxName(joinScript());
  const frame = (type, id, data = Buffer.alloc(0)) => {
    const h = Buffer.alloc(5);
    h[0] = type;
    h.writeUInt32BE(id, 1);
    return Buffer.concat([h, data]);
  };
  const open = (first) =>
    new Promise((resolve) => {
      const ws = new WebSocket(url);
      const got = [];
      ws.on("open", () => ws.send(JSON.stringify(first)));
      ws.on("message", (d) => {
        got.push(d);
        if (got.length === 1) resolve({ ws, got });
      });
      ws.on("close", () => resolve({ ws, got }));
    });
  try {
    const { ws, got } = await open({ url: `https://${name}:443/wt?X-Rbx-Capabilities=ab`, native: { joinScript: joinScript() } });
    assert.equal(got[0][0], T.READY);
    const more = got; // everything after READY lands here too
    ws.send(frame(T.DATAGRAM, 0, Buffer.from("dg")));
    ws.send(frame(T.BIDI_OPEN, 0));
    ws.send(frame(T.STREAM_DATA, 0, Buffer.from("hi")));
    await new Promise((r) => setTimeout(r, 400));
    const byType = (t) => more.filter((d) => d[0] === t);
    assert.equal(byType(T.S_UNI_OPEN).length, 1, "the bridge's stream opens on the page side");
    const serverId = byType(T.S_UNI_OPEN)[0].readUInt32BE(1);
    assert.equal(serverId % 2, 1);
    const data = byType(T.S_STREAM_DATA).map((d) => [d.readUInt32BE(1), d.subarray(5).toString()]);
    assert.deepEqual(data[0], [serverId, "/wt?X-Rbx-Capabilities=ab|128.116.1.2"], "path and join script reach the bridge");
    assert.deepEqual(data[1], [0, "hi"], "echoed on the page's own stream");
    assert.equal(byType(T.S_DATAGRAM)[0].subarray(5).toString(), "dg");
    ws.close();

    // The bridge dials the join script's address: private ones are refused.
    const lan = joinScript();
    lan.UdmuxEndpoints[0].Address = "192.168.1.1";
    const refused = await open({ url: `https://${name}:443/wt`, native: { joinScript: lan } });
    assert.equal(refused.got[0][0], T.FAILED);
    const notQdmux = await open({ url: "https://evil.example.com/wt", native: { joinScript: joinScript() } });
    assert.equal(notQdmux.got[0][0], T.FAILED);
  } finally {
    server.close();
  }
});

test("desktop joins registered with the server are found by server name", async () => {
  const { registerNativeJoin, nativeJoinForHost } = await import("../src/server/native-joins.mjs");
  const { wtWorkerPreamble } = await import("../public/assets/js/webtransport-shim.js");
  const joinScript = { UdmuxEndpoints: [{ Address: "128.116.48.33", Port: 56986 }], MachineAddress: "10.127.25.8", TokenValue: Buffer.from("00112233445566778899aabbccddeeff", "hex").toString("base64") };
  process.env.SHADOW_NATIVE_JOIN = "off"; // no warm bridge process in this test
  const host = registerNativeJoin(joinScript);
  delete process.env.SHADOW_NATIVE_JOIN;
  assert.equal(host, "00112233445566778899aabbccddeeff-0a7f1908-de9a.80743021.qdmux.roblox.com");
  assert.equal(nativeJoinForHost(host.toUpperCase()), joinScript);
  assert.equal(nativeJoinForHost("other.qdmux.roblox.com"), null);
  // Same session, the udmux address of an earlier join: still found.
  assert.equal(nativeJoinForHost(host.replace(".80743021.", ".80742a07.")), joinScript);
  assert.equal(nativeJoinForHost(host.split(".")[0] + ".example.com"), null);
  assert.equal(registerNativeJoin({ UdmuxEndpoints: [] }), null);
  // The worker preamble: qdmux hosts go to the relay with native: true, others to the worker's own.
  const sent = [];
  const self = { WebSocket: class { constructor(u) { this.u = u; setTimeout(() => this.onopen?.()); } send(m) { sent.push(m); } close() {} }, WebTransport: class { constructor(u) { this.native = u; } }, location: { href: "https://play.roblox.com/" } };
  for (const k of ["Promise", "ReadableStream", "WritableStream", "TypeError", "Error", "Uint8Array"]) self[k] = globalThis[k];
  new Function("self", wtWorkerPreamble("wss://shadow.example/wisp/wt"))(self);
  assert.equal(new self.WebTransport("https://example.com/").native, "https://example.com/");
  new self.WebTransport(`https://${host}:56986/wt`);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(JSON.parse(sent[0]), { url: `https://${host}:56986/wt`, hashes: [], native: true });
});

test("desktop join off: a refused web join goes out untouched and offers desktop join once known", async () => {
  const url = "https://gamejoin.roblox.com/v1/join-game";
  const init = { method: "POST", headers: [["content-type", "application/json"]], body: JSON.stringify({ placeId: 4242 }) };
  assert.equal(join_.isJoinRequest(url, init), true);
  assert.equal(join_.isJoinRequest("https://gamejoin.roblox.com/v1/join-game", { method: "GET" }), false);
  const sent = [];
  const reply = (status) => ({
    async fetch(u, i) {
      sent.push(i.body);
      return new Response(JSON.stringify({ status }), { status: 200 });
    },
  });
  const refused = [];
  let res = await join_.watchWebJoin(reply(2), url, init, (p) => refused.push(p));
  assert.equal((await res.json()).status, 2);
  assert.deepEqual(refused, []);
  res = await join_.watchWebJoin(reply(6), url, init, (p) => refused.push(p)); // full: not a web refusal
  assert.deepEqual(refused, []);
  assert.equal(join_.notMadeForWeb("4242"), false);
  res = await join_.watchWebJoin(reply(12), url, init, (p) => refused.push(p));
  assert.equal((await res.json()).status, 12); // Roblox's answer is passed on as is
  assert.deepEqual(refused, ["4242"]);
  assert.equal(join_.notMadeForWeb(4242), true);
  assert.deepEqual(sent.map((b) => JSON.parse(b).placeId), [4242, 4242, 4242]); // body unchanged
});
