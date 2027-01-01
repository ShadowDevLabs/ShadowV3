import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import express from "express";
import { cdnRoute, GAME_HOSTS, shelfRoute } from "../src/server/shelf.mjs";
import { gameDisplayUrl, gameEmbedUrl, gameSlug } from "../public/assets/js/game-urls.js";

test("shelf route sets the type, falls back for big files and stays inside the repos", async () => {
  const asked = [];
  const fetchImpl = async (url, { headers }) => {
    asked.push(url);
    if (url.includes("jsdelivr") && url.endsWith("big.wasm")) return new Response("too big", { status: 403 });
    if (url.endsWith("gone.js")) return new Response("", { status: 404 });
    if (url.endsWith("flash.html")) return new Response('<script>player.load("$1")</script><param name="movie" value="https://x.test/old.swf"><embed src="https://x.test/a$&.swf">');
    if (url.endsWith("dropped.js") && asked.filter((u) => u === url).length === 1) throw new TypeError("fetch failed");
    if (url.endsWith("packed.js")) return new Response("unpacked", { headers: { "content-encoding": "br", "content-length": "3" } });
    return new Response("body", { status: headers.range ? 206 : 200, headers: { "content-type": "text/plain" } });
  };
  const server = express().use("/books/shelf", shelfRoute({ fetchImpl })).listen(0);
  // http.request sends the path as written; fetch() would resolve the ".." first.
  const get = (path, headers = {}) => new Promise((done, fail) =>
    http.get({ port: server.address().port, path: "/books/shelf" + path, headers }, (res) => { res.resume(); res.on("end", () => done(res)); }).on("error", fail));
  try {
    const page = await get("/ugs/ugs/clice%20age%20baby.html");
    assert.equal(page.statusCode, 200);
    assert.match(page.headers["content-type"], /^text\/html/);
    assert.match(asked.at(-1), /^https:\/\/cdn\.jsdelivr\.net\/gh\/gmshelf\/ugs@[0-9a-f]{40}\/ugs\/clice%20age%20baby\.html$/);
    const flash = await (await fetch(`http://localhost:${server.address().port}/books/shelf/ugs/ugs/flash.html`)).text();
    assert.match(flash, /player\.load\("https:\/\/x\.test\/a\$&\.swf"\)/);
    assert.equal(await (await fetch(`http://localhost:${server.address().port}/books/shelf/ugs/packed.js`)).text(), "unpacked"); // not cut at 3 bytes
    assert.equal((await get("/ugs/dropped.js")).statusCode, 200); // asked again
    const big = await get("/seraph/seraph/x/big.wasm", { range: "bytes=0-1" });
    assert.equal(big.statusCode, 206);
    assert.equal(big.headers["content-type"], "application/wasm");
    assert.match(asked.at(-1), /^https:\/\/raw\.githubusercontent\.com\/gmshelf\/seraph\/[0-9a-f]{40}\/seraph\/x\/big\.wasm$/);
    assert.equal((await get("/seraph/seraph/gone.js")).statusCode, 404);
    const before = asked.length;
    assert.equal((await get("/other/index.html")).statusCode, 404);
    for (const path of ["/ugs/../../../npm/x.html", "/ugs/%2e%2e/%2e%2e/x.html"]) assert.equal((await get(path)).statusCode, 400);
    assert.equal(asked.length, before);
  } finally {
    server.close();
  }
});

test("cdn route serves the game hosts' files, falls back to GitHub, and never as a page or to other sites", async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    return new Response("body", { status: url.includes("blocked") && !url.includes("githubusercontent") ? 403 : 200, headers: { "content-type": url.includes("unpkg") ? "text/javascript" : "text/html" } });
  };
  const server = express().use("/books/cdn", cdnRoute({ fetchImpl })).listen(0);
  const get = (path, headers = {}) => new Promise((done, fail) =>
    http.get({ port: server.address().port, path: "/books/cdn" + path, headers }, (res) => { res.resume(); res.on("end", () => done(res)); }).on("error", fail));
  const gh = "/cdn.jsdelivr.net/gh/a/b/";
  try {
    assert.match((await get("/cdn.jsdelivr.net/gh/a/b@main/x%20y/game.js?th=76")).headers["content-type"], /javascript/);
    assert.equal(asked.at(-1), "https://cdn.jsdelivr.net/gh/a/b@main/x%20y/game.js");
    for (const [path, ref] of [
      ["cdn.jsdelivr.net/gh/blocked/b@main", "main"],
      ["cdn.jsdelivr.net/gh/blocked/b", "HEAD"],
      ["cdn.jsdelivr.net/gh/blocked/b@latest", "HEAD"],
      ["rawcdn.githack.com/blocked/b/main", "main"],
      ["cdn.statically.io/gh/blocked/b/main", "main"],
      ["cdn.statically.io/gh/blocked/b@main", "main"],
    ]) {
      assert.equal((await get(`/${path}/x/g.wasm`)).headers["content-type"], "application/wasm");
      assert.equal(asked.at(-1), `https://raw.githubusercontent.com/blocked/b/${ref}/x/g.wasm`);
    }
    await get("/cdn.statically.io/gh/a/b/main/x/g.wasm");
    assert.equal(asked.at(-1), "https://cdn.jsdelivr.net/gh/a/b@main/x/g.wasm");
    assert.equal((await get("/bbcdn.githack.com/blocked/b/raw/main/g.nds")).statusCode, 403); // Bitbucket: nothing on GitHub to try
    assert.match((await get("/unpkg.com/@ruffle-rs/ruffle")).headers["content-type"], /javascript/);
    for (const page of ["x.html", "x.HTM", "x.xhtml", "x.ht%6dl", "x"]) assert.doesNotMatch((await get(gh + page)).headers["content-type"], /html/);
    for (const doc of ["x.svg", "x.xml", "x.sv%67"]) {
      const { headers } = await get(gh + doc);
      assert.ok(headers["content-security-policy"] === "sandbox" || headers["content-type"] === "application/octet-stream", doc);
    }
    const before = asked.length;
    assert.equal((await get(gh + "x.js", { "sec-fetch-site": "cross-site" })).statusCode, 403);
    for (const path of ["/example.com/x.js", "/localhost/x.js", "/unpkg.com@example.com/x.js", "/unpkg.com.example.com/x.js"]) assert.equal((await get(path)).statusCode, 404);
    assert.equal(asked.length, before);
  } finally {
    server.close();
  }
});

test("the service worker and the player page hold the server's list of game hosts", () => {
  for (const file of ["../public/sw.js", "../public/pages/embed/index.html"]) {
    const list = /const GAME_HOSTS = (\[[^\]]*\])/.exec(readFileSync(new URL(file, import.meta.url), "utf8"))?.[1];
    assert.deepEqual(JSON.parse(list), GAME_HOSTS, file);
  }
});

test("every game is in the library once, has a category, and shelf games open under their own shadow://games/ name", () => {
  globalThis.location ??= { origin: "http://localhost" };
  const { games } = JSON.parse(readFileSync(new URL("../public/books/learningcourses.json", import.meta.url), "utf8"));
  const shelf = games.filter((g) => g.url?.startsWith("/books/shelf/"));
  assert.ok(shelf.length > 1000);
  const seen = new Set();
  assert.deepEqual(games.filter(({ label }) => seen.size === seen.add(gameSlug(label).replace(/-/g, "") || label).size).map((g) => g.label), []);
  assert.deepEqual(games.filter((g) => g.imageUrl?.startsWith("/books/covers/") && !existsSync(new URL("../public" + g.imageUrl, import.meta.url))).map((g) => g.label), []);
  assert.deepEqual(games.filter((g) => !g.categories?.length).map((g) => g.label), []);
  assert.equal(gameDisplayUrl(gameEmbedUrl({ label: "Vex 6", url: "/books/shelf/seraph/seraph/vex6/index.html" })), "shadow://games/vex-6");
});
