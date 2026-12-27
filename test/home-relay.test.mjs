import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";

const KEY = "0123456789012345678901234567890123456789";
const main = "https://accounts.example.org", mirror = "https://one.example.org", cdn = "https://pull.example.net";

test("home relay: setup codes, ownership and who gets a tunnel", { skip: typeof crypto.argon2 !== "function" }, async (t) => {
  const { accounts } = await import("../src/server/accounts/index.mjs");
  const dir = mkdtempSync(join(tmpdir(), "shadow-home-"));
  const online = new Set(), drops = [];
  const broker = createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer " + KEY);
    if (req.url.startsWith("/state/")) return res.end(JSON.stringify([...online].map((id) => ({ id, ip: "198.51.100.7", since: 1 }))));
    if (req.url === "/app/windows-amd64") return res.end("MZ");
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => (drops.push(JSON.parse(body)), res.writeHead(204).end()));
  });
  await new Promise((r) => broker.listen(0, "127.0.0.1", r));
  const file = join(dir, "accounts.sqlite");
  const service = accounts({
    SHADOW_ACCOUNT_ORIGIN: main, SHADOW_ACCOUNT_DB: file, SHADOW_CDN_KEY: "cdn", SHADOW_HOME_KEY: KEY,
    SHADOW_HOME_BROKER: "http://127.0.0.1:" + broker.address().port,
  }, fetch, async (url) => new Response("", { status: url.searchParams.get("domain") === "one.example.org" ? 200 : 403 }), undefined, { homePath: () => "/aaaaaaa/bbbbbbb/" });
  const app = express();
  app.use("/v1/api/home-broker", service.homeBroker);
  app.use("/v1/api/cdn-hosts", service.cdnHosts);
  app.use(service.middleware);
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const db = new DatabaseSync(file);
  t.after(() => { server.close(); broker.close(); db.close(); service.close(); rmSync(dir, { recursive: true, force: true }); });

  const hit = (site, path, body, headers = {}) => new Promise((resolve, reject) => {
    const req = request({ port: server.address().port, host: "127.0.0.1", path, method: body === undefined ? "GET" : "POST",
      headers: { host: new URL(site).host, ...(body !== undefined && { "content-type": "application/json" }), ...headers } }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d)).on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    }).on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const member = (name) => {
    const { id } = db.prepare("INSERT INTO users(name,salt,hash) VALUES(?,x'00',x'00') RETURNING id").get(name);
    const raw = crypto.randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO tickets VALUES(?,'mirror',?,?,NULL,?)").run(createHash("sha256").update(raw).digest("base64url"), id, mirror, Date.now() + 1e8);
    return { id, cookie: "__Host-shadow-member=" + raw };
  };
  const peak = member("peak"), other = member("other");
  const api = (who, path, body, headers) => hit(mirror, "/v1/api/account/home" + path, body, { cookie: who.cookie, ...headers });
  const ask = (path, body, headers = {}) => hit(mirror, "/v1/api/home-broker/" + path, body, { authorization: "Bearer " + KEY, ...headers });
  const tunnel = (cookie, extra) => ask("tunnel", { host: "one.example.org", origin: mirror, cookie, ...extra });

  // Signed out, and the hints the shell goes by.
  assert.deepEqual((await hit(mirror, "/v1/api/account/home")).json, { signedIn: false });
  assert.equal((await hit(mirror, "/v1/api/account/home/add", {})).status, 401);
  assert.equal((await hit(mirror, "/v1/api/account/enabled")).json.member, false);
  assert.equal((await hit(mirror, "/v1/api/account/enabled", undefined, { cookie: peak.cookie })).json.member, true);
  assert.equal((await api(peak, "/add", {}, { "sec-fetch-site": "cross-site" })).status, 403);

  // A code sets up one computer, once.
  const { code, link, download } = (await api(peak, "/add", {})).json;
  assert.equal(link, `${main}/home/${code}`);
  assert.match((await hit(main, "/home/" + code.toUpperCase())).text, /Download for Windows/);
  const file1 = await hit(main, new URL(download).pathname);
  assert.equal(file1.text, "MZ");
  assert.match(file1.headers["content-disposition"], new RegExp(`ShadowRelay-${code}\\.exe`));
  assert.match((await hit(main, "/home/install/" + code)).text, new RegExp(`link ${code}`));
  assert.equal((await hit(main, "/home/app/aaaaaaaaaa/windows-amd64")).status, 410);
  const auth = { authorization: "Bearer " + code };
  assert.deepEqual((await hit(main, "/home/claim", undefined, auth)).json, { account: "peak" });
  assert.equal((await tunnel(peak.cookie)).status, 409, "nothing to go through yet");
  const both = await Promise.all([1, 2].map(() => hit(main, "/home/claim", { name: "Gaming\u202e PC\n", platform: "windows" }, auth)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 410]);
  const { key } = both.find((r) => r.status === 200).json;
  assert.equal((await hit(main, "/home/" + code)).status, 410);
  assert.equal((await api(peak, "/added", { code })).json.state, "joined");
  assert.equal((await api(other, "/added", { code })).json.state, "expired", "someone else's code says nothing");

  let state = (await api(peak, "")).json;
  assert.equal(state.computers[0].name, "Gaming PC");
  assert.deepEqual([state.on, state.ready, state.path], [true, false, "/aaaaaaa/bbbbbbb/"]);
  const id = state.relay;
  online.add(id);
  assert.equal((await api(peak, "")).json.ready, true);

  // The broker's questions.
  assert.deepEqual((await ask("link", { key })).json, { id, uid: peak.id });
  assert.equal((await ask("link", { key: "x".repeat(43) })).status, 410);
  assert.equal((await ask("link", { key }, { authorization: "Bearer no" })).status, 404);
  assert.equal((await ask("link", { key }, { "x-forwarded-for": "1.2.3.4" })).status, 404, "not from outside");
  assert.deepEqual((await tunnel(peak.cookie)).json, { id, uid: peak.id });
  assert.equal((await tunnel(other.cookie)).status, 409);
  assert.equal((await tunnel("")).status, 401);
  assert.equal((await tunnel(peak.cookie, { origin: "https://evil.example" })).status, 403);
  assert.equal((await tunnel(peak.cookie, { origin: cdn })).status, 403);
  await hit(mirror, "/v1/api/cdn-hosts", { hosts: ["pull.example.net"] }, { authorization: "Bearer cdn" });
  assert.equal((await tunnel(peak.cookie, { origin: cdn })).status, 200, "a CDN mirror's own pages");
  assert.equal((await tunnel(peak.cookie, { host: "evil.example", origin: "https://evil.example" })).status, 403);

  // Only the owner can touch it.
  for (const [path, body] of [["/remove", { id }], ["/rename", { id, name: "x" }], ["/set", { relay: id }]])
    assert.equal((await api(other, path, body)).status, 404);
  assert.equal((await api(other, "/set", { on: true })).status, 409);

  // Off ends open tunnels; losing the perk stops new ones.
  assert.equal((await api(peak, "/set", { on: false, strict: true })).json.on, false);
  assert.deepEqual(drops.pop(), { id, unlink: false });
  assert.equal((await tunnel(peak.cookie)).status, 409);
  await api(peak, "/set", { on: true });
  db.prepare("UPDATE access_rules SET groups='[]' WHERE feature='homeRelay'").run();
  assert.equal((await tunnel(peak.cookie)).status, 403);
  assert.equal((await ask("link", { key })).status, 403);
  assert.equal((await api(peak, "/add", {})).status, 403);
  db.prepare("UPDATE access_rules SET groups='[\"public\"]' WHERE feature='homeRelay'").run();

  // The computer leaves by itself.
  assert.equal((await hit(main, "/home/bye", {}, { authorization: "Bearer " + key })).status, 200);
  assert.deepEqual(drops.pop(), { id, unlink: true });
  state = (await api(peak, "")).json;
  assert.deepEqual([state.on, state.strict, state.relay, state.computers.length], [false, true, null, 0]);
});
