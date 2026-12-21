import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { THEMES } from "../src/server/relay-decoy-content.mjs";
import { buildDecoy } from "../src/server/relay-decoy.mjs";

const dir = mkdtempSync(join(tmpdir(), "relays-"));
process.env.SHADOW_RELAY_KEY = "ab".repeat(32);
process.env.SHADOW_RELAY_DIR = dir;
const { createRelayHosts, readRelay, relayHost, relayPath, relayUrl } = await import("../src/server/relay-hosts.mjs");
const { registeredRelay } = await import("../scripts/wisp-relay.mjs");

const cliEnv = { ...process.env, SHADOW_RELAY_DIR: dir, SHADOW_RELAY_KEY: process.env.SHADOW_RELAY_KEY };
const cli = (...a) => execFileSync(process.execPath, ["scripts/wisp-relay.mjs", ...a], { env: cliEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("relayHost cleans hostnames, Host headers and URLs", () => {
  assert.equal(relayHost("Relay.Example.com.:443"), "relay.example.com");
  assert.equal(relayHost("wss://relay.example.com/abc/"), "relay.example.com");
  for (const bad of ["", "localhost", "1.2.3.4", "-a.example.com", "../etc", null]) assert.equal(relayHost(bad), undefined, String(bad));
});

test("secret paths: per host and generation, never Shadow's own transport path shape", () => {
  const a = relayPath("a.example.com", 0);
  assert.match(a, /^\/[A-Za-z0-9_-]{16}\/$/);
  assert.equal(a, relayPath("a.example.com", 0));
  assert.notEqual(a, relayPath("a.example.com", 1));
  assert.notEqual(a, relayPath("b.example.com", 0));
  for (let i = 0; i < 50; i++) assert.doesNotMatch(relayPath(`h${i}.example.com`), /^\/[a-z][a-z0-9]{6}\/$/);
});

test("decoys are complete, stable per seed, different across hosts, and give nothing away", () => {
  const seed = Buffer.from("seed-1");
  const a = buildDecoy("a.example.com", seed, Date.UTC(2026, 11, 1));
  const again = buildDecoy("a.example.com", seed, Date.UTC(2026, 11, 1));
  assert.equal(a.pages.get("/").body, again.pages.get("/").body);
  for (const p of ["/", "/archive/", "/about/", "/feed.xml", "/sitemap.xml", "/robots.txt", "/favicon.svg"]) assert.ok(a.pages.has(p), p);
  assert.ok([...a.pages.keys()].filter((p) => p.startsWith("/posts/")).length >= 4);
  const homes = new Set(Array.from({ length: 12 }, (_, i) => buildDecoy(`h${i}.example.com`, Buffer.from(`s${i}`)).pages.get("/").body));
  assert.ok(homes.size >= 11);
  const giveaway = /wisp|shadow|proxy|scramjet|relay|phantom|unblock|tunnel/i;
  for (const theme of Object.values(THEMES)) assert.doesNotMatch(JSON.stringify(theme), giveaway);
  for (const page of [...a.pages.values(), a.notFound]) assert.doesNotMatch(page.body.replaceAll("a.example.com", ""), giveaway);
});

test("CLI add / rotate / prune / remove, and singlefile's hostname lookup", () => {
  cli("add", "relay.example.com");
  const first = relayUrl("relay.example.com");
  assert.equal(registeredRelay("relay.example.com"), first);
  assert.equal(registeredRelay("wss://relay.example.com/"), undefined);
  assert.equal(registeredRelay("other.example.com"), undefined);
  cli("rotate", "relay.example.com");
  const r = readRelay("relay.example.com");
  assert.deepEqual([r.path, r.retired], [1, [0]]);
  assert.notEqual(relayUrl("relay.example.com"), first);
  cli("prune", "relay.example.com");
  assert.deepEqual(readRelay("relay.example.com").retired, []);
  assert.equal(cli("urls", "relay.example.com").trim(), relayUrl("relay.example.com"));
  cli("remove", "relay.example.com");
  assert.equal(readRelay("relay.example.com"), undefined);
});

test("server: decoy for every request, tunnel only on the secret path with an upgrade", async () => {
  // A stand-in Wisp server that records the request line and headers, then echoes.
  let seen;
  const upstream = net.createServer((s) => {
    s.on("error", () => {});
    s.once("data", (d) => {
      seen = d.toString();
      s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      s.on("data", (x) => s.writable && s.write(x));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  writeFileSync(join(dir, "decoy.example.com"), JSON.stringify({ path: 2, decoy: 0, since: Date.UTC(2026, 10, 1), retired: [1] }));

  const relays = createRelayHosts({ dir, upstream: `127.0.0.1:${upstream.address().port}` });
  const app = express();
  app.use(relays.middleware);
  app.use((_req, res) => res.send("shadow shell"));
  const server = createServer(app);
  server.on("upgrade", (req, socket, head) => {
    if (!relays.upgrade(req, socket, head, "203.0.113.9")) socket.end("HTTP/1.1 418 x\r\n\r\n");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const get = (path, host) =>
    new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode, text: async () => body }));
      })
        .on("error", reject)
        .end();
    });
  const raw = (path, host) =>
    new Promise((resolve) => {
      const s = net.connect(port, "127.0.0.1", () =>
        s.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Forwarded-For: 6.6.6.6\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`),
      );
      let out = "";
      const onHead = (d) => {
        out += d;
        if (out.includes("\r\n\r\n")) {
          s.off("data", onHead);
          if (out.startsWith("HTTP/1.1 101")) {
            s.write("ping");
            s.once("data", (e) => (s.end(), resolve({ status: 101, echo: e.toString() })));
          } else (s.end(), resolve({ status: Number(out.split(" ")[1]) }));
        }
      };
      s.on("data", onHead);
    });

  try {
    assert.equal(await (await get("/", "other.example.com")).text(), "shadow shell");
    const home = await get("/", "decoy.example.com");
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<nav>/);
    assert.equal((await get("/about", "decoy.example.com")).status, 301);
    assert.equal((await get("/nope/", "decoy.example.com")).status, 404);
    assert.equal((await get(relayPath("decoy.example.com", 2), "decoy.example.com")).status, 404, "plain GET on the secret path is the decoy's 404");

    assert.deepEqual(await raw(relayPath("decoy.example.com", 2), "decoy.example.com"), { status: 101, echo: "ping" });
    assert.match(seen, /^GET \/ HTTP\/1\.1\r\n/);
    assert.match(seen, /X-Forwarded-For: 203\.0\.113\.9/);
    assert.doesNotMatch(seen, /6\.6\.6\.6/);
    assert.equal((await raw(relayPath("decoy.example.com", 1), "decoy.example.com")).status, 101, "retired path still works");
    assert.equal((await raw(relayPath("decoy.example.com", 0), "decoy.example.com")).status, 404);
    assert.equal((await raw("/abcdefg/", "decoy.example.com")).status, 404);
    assert.equal((await raw("/abcdefg/", "other.example.com")).status, 418, "other hosts fall through");
  } finally {
    server.close();
    upstream.close();
  }
});
