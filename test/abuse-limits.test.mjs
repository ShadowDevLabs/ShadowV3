import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { clientKey, createLimiter } from "../src/server/ratelimit.js";
import { syncRouter } from "../src/server/sync.js";
import { faviconRoute } from "../src/server/favicons.mjs";

const listen = (app) => new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });

test("limits count an IPv6 /64 as one client", () => {
  assert.equal(clientKey("2001:db8:1:2::5"), clientKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
  assert.notEqual(clientKey("2001:db8:1:2::5"), clientKey("2001:db8:1:3::5"));
  assert.equal(clientKey("::ffff:1.2.3.4"), "4:1.2.3.4");
  const limiter = createLimiter(2);
  assert.deepEqual([limiter.take("a"), limiter.take("a"), limiter.take("a"), limiter.take("b")], [true, true, false, true]);
});

test("sync: per-account and new-account limits, and stale records expire", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sync-abuse-"));
  // A record nobody has written to in a year, and a crashed write's temp file.
  const stale = "f".repeat(32);
  await writeFile(join(dir, `${stale}.json`), JSON.stringify({ auth: "x", version: 1, data: "AA==" }));
  const old = new Date(Date.now() - 365 * 86_400_000);
  await utimes(join(dir, `${stale}.json`), old, old);
  await writeFile(join(dir, `${stale}.json.1.tmp`), "");
  await utimes(join(dir, `${stale}.json.1.tmp`), old, old);

  const server = await listen(express().use("/s", syncRouter({ dir, accountPerMinute: 3, newPerHour: 2 })));
  const call = (id, method = "GET", body) =>
    fetch(`http://127.0.0.1:${server.address().port}/s/${id}`, {
      method,
      headers: { authorization: `Bearer ${"ab".repeat(16)}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
    }).then((r) => r.status);
  try {
    const a = "a".repeat(32), b = "b".repeat(32), c = "c".repeat(32);
    assert.equal(await call(a, "PUT", { data: "AAAA", baseVersion: 0 }), 201);
    assert.equal(await call(a), 200);
    assert.equal(await call(a), 200);
    assert.equal(await call(a), 429, "fourth request to one account in a minute");
    assert.equal(await call(b, "PUT", { data: "AAAA", baseVersion: 0 }), 201);
    assert.equal(await call(c, "PUT", { data: "AAAA", baseVersion: 0 }), 429, "third new account from one client in an hour");
    await new Promise((r) => setTimeout(r, 100)); // the cleanup that ran on start
    assert.deepEqual((await readdir(dir)).sort(), [`${a}.json`, `${b}.json`]);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("favicons: no SVG, a lookup limit per client, and a cap on cached files", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    const svg = url.includes("evil");
    return new Response(svg ? "<svg onload=alert(1)>" : new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": svg ? "image/svg+xml" : "image/png" } });
  };
  const dir = await mkdtemp(join(tmpdir(), "fav-abuse-"));
  const server = await listen(express().get("/f", faviconRoute({ dir, fetchImpl, lookupsPerMinute: 3, maxFiles: 1 })));
  const get = (host) => fetch(`http://127.0.0.1:${server.address().port}/f?host=${host}&sz=32`).then((r) => r.status);
  try {
    assert.equal(await get("evil.example"), 404, "an SVG is never served from Shadow's origin");
    assert.equal(await get("one.example"), 200);
    assert.equal(await get("two.example"), 200);
    assert.equal(await get("three.example"), 404, "over the lookup limit: no upstream request");
    assert.equal(calls, 3);
    assert.equal(await get("one.example"), 200, "cached icons don't count");
    assert.equal((await readdir(dir)).length, 1, "the disk cache stops at maxFiles");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("sync: a device that already has the current version gets 304, no body", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sync-304-"));
  const server = await listen(express().use("/s", syncRouter({ dir })));
  const url = `http://127.0.0.1:${server.address().port}/s/${"d".repeat(32)}`;
  const auth = { authorization: `Bearer ${"ab".repeat(16)}` };
  try {
    await fetch(url, { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ data: "AAAA", baseVersion: 0 }) });
    assert.equal((await fetch(url, { headers: { ...auth, "if-none-match": '"1"' } })).status, 304);
    const stale = await fetch(url, { headers: { ...auth, "if-none-match": '"0"' } });
    assert.equal(stale.status, 200);
    assert.equal((await stale.json()).data, "AAAA");
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${"cd".repeat(16)}`, "if-none-match": '"1"' } })).status, 403, "the token is checked first");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
