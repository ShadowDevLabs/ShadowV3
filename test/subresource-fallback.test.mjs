// The server's answer for proxied subresources that bypassed the service worker
// (src/server/subresource-fallback.mjs), against a local upstream.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import vm from "node:vm";
import express from "express";
import { makeCodec, parseProxied, rewriteCss, subresourceFallback, wrapScript } from "../src/server/subresource-fallback.mjs";

// tabs.js's keyedCodec, verbatim, so the server stays compatible with what pages send.
function keyedCodec(key) {
  const xor = `for(var k="${key}",o="",i=0;i<s.length;i++)o+=String.fromCharCode(s.charCodeAt(i)^(k.charCodeAt(i%k.length)-48));`;
  return {
    encode: new Function("u", `if(!u)return u;var s=u;${xor}return encodeURIComponent(o).replace(/['()]/g,c=>"%"+c.charCodeAt(0).toString(16));`),
    decode: new Function("u", `if(!u)return u;var p=u.split("?"),s=decodeURIComponent(p[0]);${xor}return p.length>1?o+"?"+p.slice(1).join("?"):o;`),
  };
}

test("codecs match the page's, built-in and keyed", () => {
  const url = "https://arkoselabs.roblox.com/dapib/us-east-1/e75e/477.js?expiry=1&mac=MHH%2B9JFE%3D";
  const key = "47604042663";
  assert.equal(makeCodec(key).encode(url), keyedCodec(key).encode(url));
  assert.equal(makeCodec(key).decode(keyedCodec(key).encode(url)), url);
  const uv = makeCodec("");
  assert.equal(uv.decode(uv.encode(url)), url);
});

test("parses /<prefix><controller>/<frame>/<encoded>", () => {
  const codec = makeCodec("123");
  const target = "https://cdn.example.com/a/b.css?x=1";
  const p = parseProxied(`/pre/ctrl/frm/${codec.encode(target)}?%24io=https%3A%2F%2Fwww.example.com`, "/pre/", codec);
  assert.equal(p.target.href, target);
  assert.equal(p.base, "/pre/ctrl/frm/");
  assert.equal(p.initiator, "https://www.example.com");
  assert.equal(parseProxied(`/pre/ctrl/${codec.encode(target)}`, "/pre/", codec), null);
  assert.equal(parseProxied(`/pre/c/f/${codec.encode("javascript:alert(1)")}`, "/pre/", codec), null);
});

test("stylesheet urls go back through the proxy", () => {
  const out = rewriteCss(`a{background:url("img/x.png")} b{src:url(data:abc)} @import 'y.css'; c{background:url(#frag)}`, new URL("https://h.com/css/s.css"), (u) => `[${u}]`);
  assert.match(out, /url\("\[https:\/\/h\.com\/css\/img\/x\.png\]"\)/);
  assert.match(out, /url\(data:abc\)/);
  assert.match(out, /@import '\[https:\/\/h\.com\/css\/y\.css\]'/);
  assert.match(out, /url\(#frag\)/);
});

test("wrapped scripts go through the document's rewriter, or run as they are without one", () => {
  const src = "globalThis.ran = (globalThis.ran ?? '') + 'x';";
  const hooked = vm.createContext({});
  vm.runInContext(`globalThis[Symbol.for("scramjet client global")] = { config: { globals: { rewritefn: "rw" } } }; globalThis.rw = (s) => s.replace("'x'", "'rewritten'");`, hooked);
  vm.runInContext(wrapScript(src, "https://h.com/a.js"), hooked);
  assert.equal(hooked.ran, "rewritten");
  const plain = vm.createContext({});
  vm.runInContext(wrapScript(src, "https://h.com/a.js"), plain);
  assert.equal(plain.ran, "x");
});

test("answers same-origin subresource loads only, and never private targets unless allowed", async () => {
  const upstream = createServer((req, res) => {
    if (req.url.startsWith("/s.js")) return res.writeHead(200, { "content-type": "text/javascript" }).end("var hit = 1;");
    if (req.url.startsWith("/s.css")) return res.writeHead(200, { "content-type": "text/css" }).end("a{background:url(i.png)}");
    if (req.url.startsWith("/go")) return res.writeHead(302, { location: "/s.js" }).end();
    res.writeHead(404).end();
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${upstream.address().port}`;
  const codec = makeCodec("");
  const mount = (allowPrivate) => {
    const app = express();
    app.use(subresourceFallback({ configFor: () => ({ prefix: "/~/s/", codecKey: "" }), allowPrivate }));
    app.use((req, res) => res.status(404).send("shadow 404"));
    return new Promise((r) => {
      const s = app.listen(0, "127.0.0.1", () => r(s));
    });
  };
  const open = await mount(true);
  const closed = await mount(false);
  const get = (server, path, site = "same-origin", dest = "script") =>
    fetch(`http://127.0.0.1:${server.address().port}/~/s/c/f/${codec.encode(origin + path)}?%24io=${encodeURIComponent(origin)}`, {
      headers: { "sec-fetch-site": site, "sec-fetch-dest": dest },
    });
  try {
    const js = await get(open, "/s.js");
    assert.equal(js.status, 200);
    const body = await js.text();
    assert.ok(body.includes('"var hit = 1;"') && body.includes("scramjet client global"), body);
    const css = await get(open, "/s.css", "same-origin", "style");
    assert.equal(await css.text(), `a{background:url(/~/s/c/f/${codec.encode(origin + "/i.png")})}`);
    assert.equal((await get(open, "/go")).status, 200, "follows redirects");
    assert.equal(await (await get(open, "/s.js", "cross-site")).text(), "shadow 404", "other sites can't use it");
    assert.equal(await (await get(open, "/s.js", "same-origin", "document")).text(), "shadow 404", "pages still need the service worker");
    assert.equal(await (await get(open, "/s.js", "same-origin", "worker")).text(), "shadow 404");
    assert.equal((await get(closed, "/s.js")).status, 403, "private addresses refused");
  } finally {
    upstream.close();
    open.close();
    closed.close();
  }
});
