import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { cdnHostname, cdnHostRouter, cdnHostStore } from "../src/server/accounts/cdn-hosts.mjs";
import { accountDomains } from "../src/server/accounts/domains.mjs";

test("cdnHostname takes hostnames and URLs, refuses the rest", () => {
  assert.equal(cdnHostname("Shadow-X.b-cdn.net"), "shadow-x.b-cdn.net");
  assert.equal(cdnHostname("https://learn.example.org/some/path?q=1"), "learn.example.org");
  assert.equal(cdnHostname("learn.example.org."), "learn.example.org");
  for (const bad of ["", "localhost", "1.2.3.4", "https://a.example.org:8443", "ftp://a.example.org", "a..b.com", "-a.example.org", 7, null])
    assert.equal(cdnHostname(bad), undefined, String(bad));
});

test("CDN host endpoint adds, lists and removes with the API key", async () => {
  const store = cdnHostStore(new DatabaseSync(":memory:"));
  const app = express();
  app.use("/v1/api/cdn-hosts", cdnHostRouter(store, "secret-key"));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/v1/api/cdn-hosts`;
  const call = (method, body, key = "secret-key") =>
    fetch(base, {
      method,
      headers: { "content-type": "application/json", ...(key && { authorization: "Bearer " + key }) },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    assert.equal((await call("POST", { hosts: ["a.b-cdn.net"] }, null)).status, 401);
    assert.equal((await call("POST", { hosts: ["a.b-cdn.net"] }, "wrong")).status, 401);
    const added = await call("POST", { hosts: ["a.b-cdn.net", "https://B.b-cdn.net/x", "a.b-cdn.net", "bad host"], note: "pull zone 1" });
    assert.equal(added.status, 200);
    assert.deepEqual(added.body, { added: ["a.b-cdn.net", "b.b-cdn.net"], existing: [], invalid: ["bad host"] });
    assert.deepEqual((await call("POST", { host: "a.b-cdn.net" })).body.existing, ["a.b-cdn.net"]);
    const keyHeader = await fetch(base, { headers: { "x-api-key": "secret-key" } }).then((r) => r.json());
    assert.deepEqual(keyHeader.hosts.map((h) => h.host).sort(), ["a.b-cdn.net", "b.b-cdn.net"]);
    assert.equal(store.has("A.B-CDN.NET"), true);
    assert.deepEqual((await call("DELETE", { hosts: ["a.b-cdn.net", "zzz.b-cdn.net"] })).body, {
      removed: ["a.b-cdn.net"],
      missing: ["zzz.b-cdn.net"],
      invalid: [],
    });
    assert.equal(store.has("a.b-cdn.net"), false);
    assert.equal((await call("POST", {})).status, 400);
  } finally {
    server.close();
  }
});

test("endpoint is off without SHADOW_CDN_KEY", async () => {
  const app = express();
  app.use("/x", cdnHostRouter(cdnHostStore(new DatabaseSync(":memory:")), ""));
  const server = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/x`, { headers: { authorization: "Bearer " } });
    assert.equal(r.status, 503);
  } finally {
    server.close();
  }
});

test("saved CDN hosts are approved without the TLS registry and get no 8443 fallback", async () => {
  const saved = new Set(["mirror.b-cdn.net"]);
  const registry = async () => new Response("", { status: 403 });
  const { approved, isCdn } = accountDomains({}, "https://login.example.com", registry, (h) => saved.has(h));
  assert.equal(await approved("https://mirror.b-cdn.net"), true);
  assert.equal(isCdn("https://mirror.b-cdn.net"), true);
  assert.equal(await approved("https://other.b-cdn.net"), false);
  assert.equal(isCdn("https://other.b-cdn.net"), false);
  // A port, a path or the login origin itself are still refused.
  assert.equal(await approved("https://mirror.b-cdn.net:8443"), false);
  assert.equal(await approved("https://mirror.b-cdn.net/x"), false);
});
