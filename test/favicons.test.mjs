import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { faviconRoute } from "../src/server/favicons.mjs";

test("favicon route fetches once, caches in memory and on disk, validates input", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.match(url, /domain=example\.com&sz=32/);
    return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
  };
  const dir = mkdtempSync(join(tmpdir(), "fav-"));
  const app = express().get("/f", faviconRoute({ dir, fetchImpl }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/f`;
  try {
    let r = await fetch(base + "?host=www.example.com&sz=32");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.match(r.headers.get("cache-control"), /max-age=604800/);
    await fetch(base + "?host=example.com&sz=32");
    assert.equal(calls, 1);
    // A fresh instance reads the disk copy.
    const again = express().get("/f", faviconRoute({ dir, fetchImpl }));
    const s2 = again.listen(0);
    r = await fetch(`http://127.0.0.1:${s2.address().port}/f?host=example.com&sz=32`);
    assert.equal(r.status, 200);
    assert.equal(calls, 1);
    s2.close();
    assert.equal((await fetch(base + "?host=exa mple.com&sz=32")).status, 400);
    assert.equal((await fetch(base + "?host=example.com&sz=33")).status, 400);
  } finally {
    server.close();
  }
});
