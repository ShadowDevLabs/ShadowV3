// Roblox's player: the request shaping in STomp's transport (src/client/roblox-join.js), and the
// relay that hands desktop joins to the native bridge (src/server/native-relay.mjs), driven by the
// page's own end of it (src/client/relay-session.js), with a stand-in bridge.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync, chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import WebSocket from "ws";
import { RobloxRequests, desktopJoinFor, gatewayName, wasmJoinId } from "../src/client/roblox-join.js";
import { RelaySession } from "../src/client/relay-session.js";

const joinScript = () => ({
  UdmuxEndpoints: [{ Address: "128.116.1.2", Port: 443 }],
  MachineAddress: "10.0.0.5",
  NetStackPort: 53640,
  NetStackTokenValue: Buffer.from("0123456789abcdef").toString("base64"),
  gameFqdn: null,
  ServerConnections: [{ Address: "10.0.0.5", Port: 53640 }],
});
const JOIN = new URL("https://gamejoin.roblox.com/v1/join-game");
const reply = (status, body, headers = []) => ({ status, statusText: "", headers, body: new Response(typeof body === "string" ? body : JSON.stringify(body)).body });
const json = async (res) => JSON.parse(await new Response(res.body).text());
const get = (headers, name) => headers.find(([n]) => n.toLowerCase() === name)?.[1];

/** A `send` that records what goes out and answers with `answer(request)`. */
function sender(answer) {
  const sent = [];
  const send = async (url, method, body, headers) => {
    const request = { url: String(url), method, body, headers };
    sent.push(request);
    return answer(request);
  };
  return { sent, send };
}

test("a game's gateway name: token, server and port, at the address after the desktop app's", () => {
  assert.equal(gatewayName(joinScript()), "30313233343536373839616263646566-0a000005-d188.80740103.qdmux.roblox.com");
  for (const broken of [{ NetStackTokenValue: "" }, { NetStackTokenValue: "%%" }, { NetStackPort: 0 }, { MachineAddress: "::1" }, { UdmuxEndpoints: [] }, { UdmuxEndpoints: [{ Address: "1.2.3.255" }] }])
    assert.equal(gatewayName({ ...joinScript(), ...broken }), null, JSON.stringify(broken));
});

test("a refused web join goes again as the desktop app's, and the server's name is filled in", async () => {
  const { sent, send } = sender(({ headers }) =>
    get(headers, "rbx-user-agent") === "Roblox/Darwin"
      ? reply(200, { status: 2, joinScript: joinScript() }, [["Access-Control-Allow-Origin", "https://www.roblox.com"]])
      : reply(200, { status: 12, message: "playtest only" }),
  );
  const reports = [];
  const requests = new RobloxRequests({ desktop: true, report: (r) => reports.push(r) });
  const asked = JSON.stringify({ placeId: 1818, gameJoinAttemptId: "a" });
  const headers = [["cookie", "session=x"], ["x-csrf-token", "tok"], ["Rbx-User-Agent", "Roblox/Web"], ["origin", "https://play.roblox.com"]];
  const res = await requests.request(send, JOIN, "POST", asked, headers);

  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map(({ body }) => body), [asked, asked]);
  assert.deepEqual(sent[0].headers, headers, "the engine's own request goes first, untouched");
  assert.deepEqual(Object.fromEntries(sent[1].headers), {
    cookie: "session=x",
    "x-csrf-token": "tok",
    "rbx-user-agent": "Roblox/Darwin",
    origin: "https://www.roblox.com",
    referer: "https://www.roblox.com/",
  });

  const name = gatewayName(joinScript());
  assert.deepEqual(await json(res), { status: 2, joinScript: { ...joinScript(), gameFqdn: name } });
  assert.equal(get(res.headers, "access-control-allow-origin"), "https://play.roblox.com", "the player may read the answer");
  assert.equal(res.headers.filter(([n]) => /allow-origin/i.test(n)).length, 1);
  assert.deepEqual(reports, [{ refused: "1818" }, { join: [name, joinScript()] }]);
  assert.deepEqual(desktopJoinFor(`https://${name}:443/wt?X-Rbx-Capabilities=00`), joinScript(), "the fallback gets Roblox's own script");
  assert.equal(desktopJoinFor("https://example.com/wt"), null);

  // Known to be refused now: one request.
  sent.length = 0;
  await requests.request(send, JOIN, "POST", asked, headers);
  assert.deepEqual(sent.map(({ headers }) => get(headers, "rbx-user-agent")), ["Roblox/Darwin"]);
});

test("a desktop join's CSRF refusal and queueing reach the engine, which retries", async () => {
  const requests = new RobloxRequests({ desktop: true, places: ["5"] });
  const refused = sender(() => reply(403, "{}", [["x-csrf-token", "new"]]));
  const res = await requests.request(refused.send, JOIN, "POST", '{"placeId":5}', []);
  assert.equal(res.status, 403);
  assert.equal(get(res.headers, "x-csrf-token"), "new");
  assert.match(get(res.headers, "access-control-expose-headers"), /x-csrf-token/);
  const queued = sender(() => reply(200, { status: 0, jobId: null }));
  assert.deepEqual(await json(await requests.request(queued.send, JOIN, "POST", '{"placeId":5}', [])), { status: 0, jobId: null });
  assert.equal(queued.sent.length, 1);
});

test("an admitted web join, and everything else, is left as it is", async () => {
  const { sent, send } = sender(() => reply(200, { status: 2, joinScript: { gameFqdn: "x.roblox.com" } }));
  const requests = new RobloxRequests({ desktop: true });
  assert.equal((await json(await requests.request(send, JOIN, "POST", '{"placeId":5}', []))).joinScript.gameFqdn, "x.roblox.com");
  assert.equal(sent.length, 1);
  assert.equal(await requests.request(send, new URL("https://www.roblox.com/home"), "GET", null, []), null);
  assert.equal(await requests.request(send, JOIN, "GET", null, []), null);
});

test("desktop join off: the join goes out once, untouched, and only a web refusal is reported", async () => {
  let status;
  const { sent, send } = sender(() => reply(200, { status }));
  const reports = [];
  const requests = new RobloxRequests({ desktop: false, report: (r) => reports.push(r) });
  const asked = JSON.stringify({ placeId: 4242 });
  // Admitted, full, not made for web.
  for (status of [2, 6, 12]) assert.equal((await json(await requests.request(send, JOIN, "POST", asked, []))).status, status);
  assert.deepEqual(reports, [{ refused: "4242" }]);
  assert.deepEqual(sent.map(({ body }) => body), [asked, asked, asked]);
});

test("a signed-in launch gets roblox.com's launch id", async () => {
  const start = new URL("https://play.roblox.com/games/start?placeId=1818");
  const signedIn = sender(() => reply(200, { id: 7 }));
  const requests = new RobloxRequests();
  const cookie = [["cookie", "a=b; .ROBLOSECURITY=x; c=d"]];
  const res = await requests.request(signedIn.send, start, "GET", null, cookie);
  assert.equal(res.status, 302);
  const to = new URL(get(res.headers, "location"));
  assert.equal(to.searchParams.get("placeId"), "1818");
  assert.equal(to.searchParams.get("wasmJoinId"), await wasmJoinId(7));
  assert.match(to.searchParams.get("wasmJoinId"), /^3f[0-9a-f]{16}$/);
  assert.equal(await requests.request(signedIn.send, to, "GET", null, cookie), null, "once only");
  assert.equal((await requests.request(signedIn.send, start, "GET", null, cookie)).status, 302);
  assert.equal(signedIn.sent.length, 1, "who is signed in is asked once per session");
  // Signed out: Roblox sends the player to its login.
  assert.equal(await requests.request(signedIn.send, start, "GET", null, []), null);
  const expired = sender(() => reply(401, { errors: [{}] }));
  assert.equal(await new RobloxRequests().request(expired.send, start, "GET", null, cookie), null);
});

test("without WebGPU the engine is told to use WebGL", async () => {
  const url = new URL("https://clientsettingscdn.roblox.com/v2/settings/application/WebClientApp");
  const { send } = sender(() => reply(200, { applicationSettings: { FFlagWasmPreferWebGPU: "True", Other: "1" } }));
  const res = await new RobloxRequests().request(send, url, "GET", null, []); // Node has no navigator.gpu
  assert.deepEqual((await json(res)).applicationSettings, { FFlagWasmPreferWebGPU: "False", Other: "1" });
});

test("the engine's files may come straight from Roblox's CDN, the site's may not", async () => {
  const { directCandidate } = await import("../public/assets/js/direct-cdn.js");
  for (const file of ["WebClient.wasm.br", "WebClient.js", "content/fonts/a.json", "content/textures/b.png"])
    assert.equal(directCandidate(`https://setup.rbxcdn.com/webclient/version-1-RobloxWebClient/${file}`), true, file);
  for (const url of ["https://js.rbxcdn.com/a.js", "https://css.rbxcdn.com/a.css", "https://www.roblox.com/", "http://setup.rbxcdn.com/a", "https://setup.rbxcdn.com.evil.example/a"])
    assert.equal(directCandidate(url), false, url);
});

test("the player is navigated, never dialed: a dialed document can't be isolated", async () => {
  const { StompEngine } = await import("../public/assets/js/stomp-engine.js");
  const engine = new StompEngine({});
  engine.dial = true;
  const shown = [];
  engine.StompController = { justCallStomp: async (_frame, url) => shown.push(["dialed", url]) };
  const frame = { go: async (url) => shown.push(["navigated", url]) };
  await engine.go(frame, "https://play.roblox.com/games/start?placeId=1");
  await engine.go(frame, "https://www.roblox.com/login");
  assert.deepEqual(shown, [["navigated", "https://play.roblox.com/games/start?placeId=1"], ["dialed", "https://www.roblox.com/login"]]);
});

// A stand-in for `python3 native_bridge_boot.py`: answers `-c import aioquic`, says ready, opens one
// stream of its own, and echoes datagrams and stream frames back.
function fakeBridge() {
  const file = join(mkdtempSync(join(tmpdir(), "bridge-")), "python3");
  writeFileSync(
    file,
    `#!${process.execPath}
if (process.argv.includes("-c")) process.exit(0);
// native_bridge_boot.py's handshake: one length-prefixed JSON frame of settings, then bridge frames.
const out = (b) => { const h = Buffer.alloc(4); h.writeUInt32LE(b.length); process.stdout.write(Buffer.concat([h, b])); };
let settings = null;
let buf = Buffer.alloc(0);
process.stdin.on("end", () => process.exit(0));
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
    out(Buffer.concat([Buffer.from([3]), sid]));
  }
});
`,
  );
  chmodSync(file, 0o755);
  return file;
}

// The stand-in is a #! script, which Windows can't run.
test("the relay carries desktop joins to the bridge, for Shadow's own pages only", { skip: process.platform === "win32" && "the stand-in bridge is a #! script" }, async (t) => {
  const fake = fakeBridge();
  const python = process.env.PYTHON;
  process.env.PYTHON = fake;
  const { createNativeRelay } = await import("../src/server/native-relay.mjs");
  if (python === undefined) delete process.env.PYTHON;
  else process.env.PYTHON = python;
  let allowed = true;
  const server = createServer();
  server.on("upgrade", createNativeRelay({ allowed: () => allowed, perIp: 2 }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.close();
    rmSync(dirname(fake), { recursive: true });
  });
  const host = `127.0.0.1:${server.address().port}`;
  const from = (origin) => class extends WebSocket {
    constructor(url) {
      super(url, { origin });
      this.on("error", () => {});
    }
  };
  const Own = from(`http://${host}`);
  const url = `https://${gatewayName(joinScript())}:443/wt?X-Rbx-Capabilities=ab`;
  const open = (request, Socket = Own) => RelaySession.open(`ws://${host}/`, request, Socket);
  const text = (bytes) => new TextDecoder().decode(bytes);
  const bytes = (s) => new TextEncoder().encode(s);

  const session = await open({ url, joinScript: joinScript() });
  assert.equal(session.max_datagram_size, 1200);
  const theirs = await session.accept_uni();
  assert.equal(theirs % 2, 1);
  assert.equal(text(await session.read(theirs, 1e4)), "/wt?X-Rbx-Capabilities=ab|128.116.1.2", "path and join script reach the bridge");
  assert.equal(await session.read(theirs, 1e4), undefined, "and its end");
  const ours = await session.open_bi();
  await session.write(ours, bytes("hi"));
  await session.finish(ours);
  assert.equal(text(await session.read(ours, 1)), "h", "no more than asked for");
  assert.equal(text(await session.read(ours, 1e4)), "i");
  assert.equal(await session.read(ours, 1e4), undefined);
  assert.equal(session.send_datagram(bytes("dg")), true);
  assert.equal(text(await session.read_datagram()), "dg");

  // Two at once per visitor here.
  const second = await open({ url, joinScript: joinScript() });
  await assert.rejects(open({ url, joinScript: joinScript() }), /handshake/);
  for (const s of [session, second]) {
    s.close(3, "bye");
    assert.deepEqual(await s.closed(), { closeCode: 3, reason: "bye" });
    await new Promise((r) => (s.ws.readyState === 3 ? r() : s.ws.once("close", r)));
  }
  await new Promise((r) => setTimeout(r, 50));

  // The bridge dials the join script's address: private ones are refused.
  const lan = joinScript();
  lan.UdmuxEndpoints[0].Address = "192.168.1.1";
  await assert.rejects(open({ url, joinScript: lan }), /isn't allowed/);
  await assert.rejects(open({ url: "https://evil.example.com/wt", joinScript: joinScript() }), /Bad desktop join/);
  // Another site's page, and a visitor without the Roblox permission.
  await assert.rejects(open({ url, joinScript: joinScript() }, from("https://evil.example.com")), /handshake/);
  allowed = false;
  await assert.rejects(open({ url, joinScript: joinScript() }), /handshake/);
});

test("the settings fallback covers every system's file", async () => {
  for (const name of ["WindowsWebClientApp", "MacWebClientApp", "WebClientApp/bucket/beta"]) {
    const { send } = sender(() => reply(200, { applicationSettings: { FFlagWasmPreferWebGPU: "True" } }));
    const res = await new RobloxRequests().request(send, new URL(`https://clientsettingscdn.roblox.com/v2/settings/application/${name}`), "GET", null, []);
    assert.equal((await json(res)).applicationSettings.FFlagWasmPreferWebGPU, "False", name);
  }
});

test("browsing pages get their own process, pages that sign in or take payment don't", async () => {
  const { isolatedPage, canIsolate } = await import("../public/assets/js/roblox-isolate.js");
  for (const path of ["home", "charts?device=computer", "games/920587237/Adopt-Me", "users/1/profile", "de/charts"]) assert.equal(isolatedPage(`https://www.roblox.com/${path}`), true, path);
  for (const url of ["https://www.roblox.com/", "https://www.roblox.com/login", "https://www.roblox.com/CreateAccount", "https://www.roblox.com/my/account", "https://www.roblox.com/upgrades/robux", "https://auth.roblox.com/games/1", "https://www.roblox.com/gamesque"])
    assert.equal(isolatedPage(url), false, url);
  const chrome = (version, more = "") => ({ userAgent: `Mozilla/5.0 (X11; CrOS x86_64) Chrome/${version}.0.0.0 ${more}Safari/537.36` });
  assert.deepEqual([canIsolate(chrome(137)), canIsolate(chrome(136)), canIsolate(chrome(150, "Mobile ")), canIsolate({ userAgent: "Firefox/160.0" })], [true, false, false, false]);
});
