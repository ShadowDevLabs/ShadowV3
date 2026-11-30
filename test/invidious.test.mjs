import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { prefixHtml, prefixScript, prefixCss, prefixManifest, prefixLocation, invidiousProxy } from "../src/server/invidious.mjs";

test("Invidious's root URLs get the /in prefix", () => {
  const html = prefixHtml(`<head></head><a href="/watch?v=1">a</a><a href="//cdn/x">b</a><a href="/in/x">c</a><img srcset="/vi/a/1.jpg 1x, /vi/a/2.jpg 2x"><form action="/search"></form><div style="background:url(/ggpht/x)"></div><script type="application/json">{"thumb":"/vi/a.jpg","title":"/s"}</script><a href="https://site.test/feed/popular">d</a>`, "site.test");
  assert.match(html, /^<head><script>\(\(\)=>/); // the runtime script first
  for (const want of ['href="/in/watch?v=1"', 'href="//cdn/x"', 'href="/in/x"', 'srcset="/in/vi/a/1.jpg 1x, /in/vi/a/2.jpg 2x"', 'action="/in/search"', "url(/in/ggpht/x)", '"thumb":"/in/vi/a.jpg"', '"title":"/s"', 'href="https://site.test/in/feed/popular"']) {
    assert.ok(html.includes(want), want);
  }
  assert.equal(prefixScript(`f('/api/v1/x'); g("/r/text"); h = "/"; i = "\\/vi\\/a"`), `f('/in/api/v1/x'); g("/r/text"); h = "/in/"; i = "\\/in\\/vi\\/a"`);
  assert.equal(prefixCss(`a{b:url("/fonts/x")}c{d:url(//e/f)}`), `a{b:url("/in/fonts/x")}c{d:url(//e/f)}`);
  assert.equal(prefixManifest(`<BaseURL>/videoplayback?a</BaseURL><S media="/companion/x"/>\n/sb/a/M0.jpg`, "h"), `<BaseURL>/in/videoplayback?a</BaseURL><S media="/in/companion/x"/>\n/in/sb/a/M0.jpg`);
  assert.equal(prefixLocation("/login", "site.test", "http://127.0.0.1:3000"), "/in/login");
  assert.equal(prefixLocation("http://127.0.0.1:3000/feed", "site.test", "http://127.0.0.1:3000"), "/in/feed");
  assert.equal(prefixLocation("https://accounts.example/x", "site.test", "http://127.0.0.1:3000"), "https://accounts.example/x");
});

test("the /in proxy: pages rewritten, media streamed with ranges, cookies scoped, 503 while down", async () => {
  const upstream = createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "PREFS=1; path=/" });
      return res.end(`<head></head><a href="/watch">w</a>`);
    }
    if (req.url.startsWith("/companion/videoplayback")) {
      res.writeHead(206, { "content-type": "video/mp4", "content-range": "bytes 0-9/100", "content-length": 10 });
      return res.end(Buffer.alloc(10, 1));
    }
    res.writeHead(302, { location: "/feed/popular" });
    res.end();
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${upstream.address().port}`;
  let up = null;
  const app = express();
  app.use("/in", invidiousProxy({ upstream: () => up, companion: () => base }));
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(url + "/in/")).status, 503);
    up = base;
    const page = await fetch(url + "/in/");
    assert.match(await page.text(), /href="\/in\/watch"/);
    assert.match(page.headers.get("set-cookie"), /Path=\/in\//);
    const media = await fetch(url + "/in/companion/videoplayback?x", { headers: { range: "bytes=0-9" } });
    assert.equal(media.status, 206);
    assert.equal((await media.arrayBuffer()).byteLength, 10);
    const redirect = await fetch(url + "/in/login", { redirect: "manual" });
    assert.equal(redirect.headers.get("location"), "/in/feed/popular");
    const bare = await fetch(url + "/in", { redirect: "manual" });
    assert.equal(bare.headers.get("location"), "/in/");
  } finally {
    server.close();
    upstream.close();
  }
});
