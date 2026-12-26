import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { buildUiRewrite, minifyAsset, applyCloak, resolveCloak, proxyConfig, CLOAK_PRESETS, domainMatcher, installObfuscation, __testing } from "../src/server/obfuscation.mjs";
import { ops } from "../src/server/ops.mjs";
// The decoy lives in shadow-ops; these tests run when it is installed (npm run ops).
const needsOps = { skip: !ops && "shadow-ops is not installed" };
// Read from the installed decoy rather than spelled out here: this repo is public, the decoy isn't.
const installed = ops?.loadDecoy();
const brand = installed?.decoy.toString().match(/<meta property="og:site_name" content="([^"]*)"/)[1];
const brandRe = brand && new RegExp(brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
import { gunzipSync } from "node:zlib";

test("cloak updates the head and language while preserving the visible loader brand", () => {
  const page = `<html lang="en"><head>\n  <!--CLOAK:START-->\n  <title>Shadow</title>\n  <!--CLOAK:END-->\n</head><span>ShadowV3</span>`;
  const cloak = { ...CLOAK_PRESETS.ixl, title: 'A "quoted" <title>', lang: "fr" };
  const out = applyCloak(page, cloak);
  assert.ok(out.includes("<title>A &quot;quoted&quot; &lt;title&gt;</title>") && out.includes('<html lang="fr"'));
  assert.ok(!out.includes("CLOAK") && out.includes("<span>ShadowV3</span>") && !out.includes("<title>Shadow</title>"));
  const off = applyCloak(page, null);
  assert.ok(off.includes("<title>Shadow</title>") && !off.includes("CLOAK") && off.includes("ShadowV3"));
  assert.equal(resolveCloak("off", "s"), null);
  assert.equal(resolveCloak("khan", "s"), CLOAK_PRESETS.khan);
  assert.equal(resolveCloak("random", "s"), resolveCloak("random", "s"), "random is fixed by the seed");
  assert.equal(resolveCloak("nope", "s"), resolveCloak("random", "s"), "unknown names count as random");
  if (ops) {
    assert.equal(resolveCloak(undefined, "s"), CLOAK_PRESETS.lesson, "the decoy's own title is the default");
    assert.match(CLOAK_PRESETS.lesson.title, brandRe);
    assert.match(CLOAK_PRESETS.lesson.favicon, /^data:image\/svg\+xml,/);
  } else {
    assert.equal(CLOAK_PRESETS.lesson, null);
    assert.equal(resolveCloak(undefined, "s"), resolveCloak("random", "s"), "without the decoy the default is random");
  }
  for (let i = 0; i < 50; i++) assert.ok(resolveCloak("random", `seed${i}`), "random never picks off");
});

test("proxy config is seeded, avoids reserved paths, and its codec round-trips", () => {
  const a = proxyConfig("seed");
  assert.deepEqual(a, proxyConfig("seed"));
  assert.match(a.prefix, /^\/[a-z][a-z0-9]{5}\/$/);
  assert.match(a.codecKey, /^[0-7]{11}$/);
  assert.notEqual(proxyConfig("seed", new Set([a.prefix.slice(1, -1)])).prefix, a.prefix);

  // The client's keyedCodec, taken from tabs.js so this tests the shipped code.
  const source = readFileSync(new URL("../public/assets/js/tabs.js", import.meta.url), "utf8");
  const keyedCodec = new Function(source.match(/function keyedCodec[\s\S]*?\r?\n}\r?\n/)[0] + "return keyedCodec;")();
  const { encode, decode } = keyedCodec(a.codecKey);
  for (const url of ["https://example.com/a/b?x=1&y=ü", "https://日本.jp/😀", ""]) {
    assert.ok(!encode(url).includes("/"));
    assert.equal(decode(encode(url)), url);
  }
  assert.equal(decode(encode("https://a.b/c") + "?q=1"), "https://a.b/c?q=1");
});

test("DOM names are renamed consistently; names used as data are kept", () => {
  const sources = new Map([
    ["/index.html", `<div id="panel" class="card hot"><label for="panel">x</label></div><option value="dark">
<script src="/app.js"></script>`],
    ["/site.css", `.card:hover > #panel, .hot { color: red; overflow: hidden }\n:root.dark { --a: #fff }\n@media (max-width: 9px) { .card { margin: 0 } }`],
    ["/app.js", `document.getElementById("panel").classList.toggle("hot", true);
document.querySelector(".card #panel");
el.innerHTML = \`<i class="card \${x}">\`;
localStorage.setItem("panel-size", 1); // a key, not a DOM name
const tab = "tab-" + id; // fragment: anything starting with tab- stays
const re = /"card"/; // regex, not a string
style.textContent = \`
  * { box-sizing: border-box; }
  .card { color: red; }\`;`],
    ["/more.css", `.tab-x { } :root.aurora { } :root.ember { }`],
    ["/themes.json", JSON.stringify([{ value: "aurora" }, { value: "ember" }])],
  ]);
  const { map, render, assetPath } = buildUiRewrite(sources, "seed");
  for (const name of ["panel", "card", "hot"]) assert.match(map.get(name), /^[a-z][a-z0-9]{4,8}$/);
  assert.ok(!map.has("aurora") && !map.has("ember"), "theme names read from JSON match CSS selectors");
  assert.ok(!map.has("dark"), "value= data keeps its name");
  assert.ok(!map.has("tab-x"), "names built from a fragment keep their name");

  const [panel, card, hot] = ["panel", "card", "hot"].map((n) => map.get(n));
  const html = render("/index.html", sources.get("/index.html"));
  assert.ok(html.includes(`id="${panel}" class="${card} ${hot}"`) && html.includes(`for="${panel}"`));
  assert.match(assetPath("/app.js"), /^\/[a-z][a-z0-9]{4}\/[a-z][a-z0-9]{9}\.js$/);
  assert.ok(html.includes(`src="${assetPath("/app.js")}"`), "script tags load the random path");
  assert.ok(buildUiRewrite(sources, "seed", new Set([assetPath("/app.js").split("/")[1]])).assetPath("/app.js").split("/")[1] !== assetPath("/app.js").split("/")[1], "the asset folder avoids reserved names");
  const css = render("/site.css", sources.get("/site.css"));
  assert.ok(css.includes(`.${card}:hover > #${panel}, .${hot} { color: red; overflow: hidden }`) && css.includes(`#fff`));
  assert.ok(css.includes(`{ .${card} {`));
  const js = render("/app.js", sources.get("/app.js"));
  assert.ok(js.includes(`getElementById("${panel}").classList.toggle("${hot}"`));
  assert.ok(js.includes(`".${card} #${panel}"`) && js.includes(`class="${card} \${x}"`));
  assert.ok(js.includes(`"panel-size"`) && js.includes(`/"card"/`));
  assert.ok(js.includes(`  .${card} { color: red; }`), "CSS built inside a script is renamed too");

  assert.notEqual(buildUiRewrite(sources, "other").map.get("card"), card, "a new seed gives new names");
});

test("minifying strips comments and readable code but leaves data scripts alone", () => {
  const html = `<!-- note --><script>
  // secret
  function hello(name) { return "hi " + name; }
</script>
<script type="application/ld+json">{ "a": 1 }</script><script src="/x.js"></script><style>/* c */ .a { color: red; }</style>`;
  const out = minifyAsset("/p.html", html);
  assert.ok(!out.includes("note") && !out.includes("secret") && !out.includes("/* c */"));
  assert.ok(out.includes("function hello(") && out.includes('{ "a": 1 }') && out.includes('<script src="/x.js"></script>'));
  assert.equal(minifyAsset("/a.css", ".a {\n  color: red;\n}\n"), ".a{color:red}");
  assert.equal(minifyAsset("/broken.js", "let = ;"), "let = ;", "a file esbuild can't parse is served as is");
});


test("SHADOW_DOMAINS: each listed domain gets its own site, shared by its subdomains; other hosts get the default", () => {
  const listed = domainMatcher("a.test, *.b.test");
  assert.equal(listed("a.test"), "a.test");
  assert.equal(listed("X.A.test"), "a.test");
  assert.equal(listed("c.b.test."), "b.test");
  for (const host of ["evila.test", "a.test.evil", "", undefined]) assert.equal(listed(host), undefined);
  assert.equal(domainMatcher("")("a.test"), undefined);

  // A cache of one site: every switch between domains evicts one and rebuilds the other.
  Object.assign(process.env, { SHADOW_DOMAINS: "a.test,b.test", SHADOW_UI_SEED: "s", SHADOW_OBFUSCATE: "on", SHADOW_SITE_CACHE: "1" });
  const routes = {};
  const app = { get: (path, fn) => (routes[path] = fn), use() {} };
  const { page } = installObfuscation(app, { publicPath: fileURLToPath(new URL("../public", import.meta.url)) });
  for (const name of ["SHADOW_DOMAINS", "SHADOW_UI_SEED", "SHADOW_OBFUSCATE", "SHADOW_SITE_CACHE"]) delete process.env[name];
  const first = page("/index.html", "a.test");
  page("/index.html", "b.test");
  assert.equal(page("/index.html", "a.test"), first, "a site rebuilt after eviction is the same site");
  const call = (path, req) => { let out; routes[path](req, { set() {}, json: (v) => (out = v) }); return out; };
  const config = (hostname) => call("/v1/api/config", { hostname });
  assert.notDeepEqual(config("a.test"), config("b.test"));
  assert.deepEqual(config("a.test"), config("A.test"));
  assert.deepEqual(config("a.test"), config("random1.a.test."), "subdomains share their domain's site: no build per made-up host");
  assert.deepEqual(config("evil.test"), config("localhost")); // unlisted hosts share the default site
  assert.notEqual(page("/index.html", "a.test"), page("/index.html", "b.test"));
});

test("the proxy runtime moves to seeded paths, references follow, and it still loads", () => {
  const require = createRequire(import.meta.url);
  const publicPath = fileURLToPath(new URL("../public", import.meta.url));
  const scramjet = require("@mercuryworkshop/scramjet/path").scramjetPath;
  const controller = dirname(require.resolve("@mercuryworkshop/scramjet-controller"));
  const runtime = new Map([
    ["/scramjet/scramjet.js", join(scramjet, "scramjet.js")],
    ["/scramjet/scramjet.wasm", join(scramjet, "scramjet.wasm")],
    ["/controller/controller.api.js", join(controller, "controller.api.js")],
    ["/controller/controller.inject.js", join(controller, "controller.inject.js")],
    ["/controller/controller.sw.js", join(controller, "controller.sw.js")],
    ["/epoxy/index.mjs", join(dirname(require.resolve("@mercuryworkshop/epoxy-transport")), "index.mjs")],
  ]);
  Object.assign(process.env, { SHADOW_UI_SEED: "s", SHADOW_OBFUSCATE: "on" });
  const { page, wispPath } = installObfuscation({ get() {}, use() {} }, { publicPath, runtime });
  for (const name of ["SHADOW_UI_SEED", "SHADOW_OBFUSCATE"]) delete process.env[name];

  const tabs = page("/assets/js/tabs.js");
  const worker = page("/sw.js");
  for (const body of [tabs, worker, page("/settings/index.html")]) {
    assert.ok(!/["'`]\/(?:scramjet|controller|epoxy)\//.test(body), "no well-known runtime path is left");
  }
  assert.match(wispPath(), /^\/[a-z0-9]{7}\/$/);
  assert.ok(tabs.includes(`\${location.host}${wispPath()}`) && !tabs.includes("${location.host}/g4n8q2x/"));

  const moved = (body) => [...body.matchAll(/["'`](\/[a-z0-9]{5}\/[a-z0-9]{10}\.(?:js|wasm))["'`]/g)].map((m) => m[1]);
  const api = [...new Set(moved(tabs))].map((path) => page(path)).find((body) => body?.includes("injectPath:"));
  assert.ok(api, "tabs.js loads the controller from its seeded path");
  const [scramjetJs, injectJs, wasmPath] = ["scramjetPath", "injectPath", "wasmPath"].map((key) => api.match(new RegExp(`${key}:"([^"]+)"`))[1]);
  assert.ok(page(scramjetJs)?.includes("globals:{wrapfn:"), "scramjet.js is served where the controller looks");
  for (const body of [tabs, worker, api, page(scramjetJs), page(injectJs)]) {
    assert.ok(!/\$scram|scramtag|__scramjet_controller"/.test(body), "no Scramjet global, marker or database name is left");
    assert.ok(!/scramjet-attr|scramjet-injected/.test(body), "no Scramjet attribute name is left for proxied pages' elements");
  }
  assert.ok(page(injectJs), "the inject script is served where the controller looks");
  assert.ok(api.includes(`maskedfiles:["${injectJs.split("/").pop()}",`), "the inject script stays hidden from stack traces");
  assert.ok(!api.includes("sourceMappingURL"));
  const wasm = page(wasmPath);
  assert.ok(WebAssembly.validate(wasm), "the wasm with its seeded section is still valid");
  assert.ok(!/\$scram|scramtag/.test(wasm.toString("latin1")), "the names the rewriter writes into pages are renamed in the wasm too");
  assert.notDeepEqual(wasm.subarray(0, readFileSync(runtime.get("/scramjet/scramjet.wasm")).length + 1), readFileSync(runtime.get("/scramjet/scramjet.wasm")), "its bytes differ per deploy");
  assert.ok(moved(worker).length && moved(worker).every((path) => page(path) !== undefined), "everything the worker imports is served");
});

test("fast site builds serve exactly what the reference builder does", () => {
  const { prepareShell, referenceSite, buildSite } = __testing;
  const require = createRequire(import.meta.url);
  const publicPath = fileURLToPath(new URL("../public", import.meta.url));
  const scramjet = require("@mercuryworkshop/scramjet/path").scramjetPath;
  const controller = dirname(require.resolve("@mercuryworkshop/scramjet-controller"));
  const runtime = new Map([
    ["/scramjet/scramjet.js", join(scramjet, "scramjet.js")],
    ["/scramjet/scramjet.wasm", join(scramjet, "scramjet.wasm")],
    ["/controller/controller.api.js", join(controller, "controller.api.js")],
    ["/controller/controller.inject.js", join(controller, "controller.inject.js")],
    ["/controller/controller.sw.js", join(controller, "controller.sw.js")],
    ["/epoxy/index.mjs", join(dirname(require.resolve("@mercuryworkshop/epoxy-transport")), "index.mjs")],
  ]);
  const shell = prepareShell(publicPath, runtime);
  const reserved = new Set(["assets", "css", "dist"]);
  const bytes = (entry) => (entry.job ? entry.job.body ?? gunzipSync(entry.job.gzip) : gunzipSync(entry.gzip));
  const seeded = (body) => [...new Set(String(body).match(/\/[a-z][a-z0-9]{4}\/[a-z][a-z0-9]{9}\.(?:js|css|wasm|ttf)/g))].sort();
  const cloak = process.env.SHADOW_CLOAK;
  try {
    for (const [seed, choice] of [["s", undefined], ["another seed", "khan"], ["third", "off"]]) {
      if (choice) process.env.SHADOW_CLOAK = choice;
      else delete process.env.SHADOW_CLOAK;
      const ref = referenceSite(seed, shell, reserved);
      const fast = buildSite(seed, shell, reserved);
      assert.deepEqual(fast.config, ref.config);
      assert.equal(fast.wispPath, ref.wispPath);
      assert.deepEqual([...fast.served.keys()].sort(), [...ref.served.keys()].sort(), "the same request paths");
      assert.match(String(bytes(ref.served.get("/assets/js/cipher-text.js"))), /Object\(\{"0":"[Ⲁ-ⳣ]".*"a":"[Ⲁ-ⳣ]"/, "cipher-text.js gets the seed's table");
      const swPaths = new Set([...ref.served].filter(([, e]) => e.worker).map(([path]) => path));
      for (const [path, entry] of ref.served) {
        const mine = fast.served.get(path);
        assert.equal(mine.cache, entry.cache, `${path}: Cache-Control`);
        assert.equal(mine.worker, entry.worker, `${path}: worker flag`);
        // The worker is minified before its seeded names go in rather than after: same references.
        if (swPaths.has(path)) assert.deepEqual(seeded(bytes(mine)), seeded(bytes(entry)), `${path}: what the worker loads`);
        else assert.ok(Buffer.from(bytes(mine)).equals(Buffer.from(bytes(entry))), `${path} (seed ${seed}): same bytes`);
      }
      // Shadow's pages are also served at seeded paths, which the shell and the worker are given.
      const games = String(bytes(ref.served.get("/pages/games.html")));
      const seededPage = [...ref.served.keys()].find((p) => /^\/[a-z][a-z0-9]{4}\/[a-z][a-z0-9]{9}\.html$/.test(p) && String(bytes(ref.served.get(p))) === games);
      assert.ok(seededPage, "pages/games.html has a seeded path");
      for (const path of ["/assets/js/tabs.js", "/sw.js"]) {
        const body = String(bytes(fast.served.get(path)));
        assert.ok(!body.includes("__shadow_pages__") && body.includes(seededPage), `${path} gets the seeded page paths`);
      }
    }
  } finally {
    if (cloak === undefined) delete process.env.SHADOW_CLOAK;
    else process.env.SHADOW_CLOAK = cloak;
  }
});

test("helpers, className tails and id comparisons rename; prose, events and storage keys don't pin names", () => {
  const sources = new Map([
    ["/page.html", `<div id="syncCode" class="tab hidden list"></div><p id="status"></p><b class="active fav"></b><i class="theme"></i>`],
    ["/app.js", `const $=e=>document.getElementById(e);$("syncCode").value=1;
if(e.target.id!=="status")x();
n.className="fav"+(o?" active":"");
toast("Remove from list");
img.style.visibility="hidden";
w.addEventListener("tab",f);
settings.get("theme");
el.textContent=\`\${n} tab\${n===1?"":"s"}\`;
const id="tab-"+n;`],
    ["/site.css", `.tab-x{}.hidden{}.list{}.theme{}`],
  ]);
  const { map, render } = buildUiRewrite(sources, "seed");
  for (const name of ["syncCode", "status", "active", "fav", "list", "hidden", "tab", "theme"]) assert.ok(map.has(name), `${name} is renamed`);
  assert.ok(!map.has("tab-x"), "names built from a fragment stay");
  const js = render("/app.js", sources.get("/app.js"));
  assert.ok(js.includes(`$("${map.get("syncCode")}")`), "getElementById helper");
  assert.ok(js.includes(`!=="${map.get("status")}"`), "id comparison");
  assert.ok(js.includes(`" ${map.get("active")}"`), "class added in a className expression");
  for (const data of ['"Remove from list"', 'visibility="hidden"', 'addEventListener("tab"', 'get("theme")', '"tab-"']) assert.ok(js.includes(data), `data left alone: ${data}`);
});

test("shell pages answer with the decoy unless asked with X-Requested-With; assets don't", needsOps, async () => {
  Object.assign(process.env, { SHADOW_UI_SEED: "decoy", SHADOW_OBFUSCATE: "on" });
  let middleware;
  installObfuscation({ get() {}, use: (fn) => (middleware = fn) }, { publicPath: fileURLToPath(new URL("../public", import.meta.url)) });
  for (const name of ["SHADOW_UI_SEED", "SHADOW_OBFUSCATE"]) delete process.env[name];
  const serve = (path, headers = {}) => new Promise((resolve, reject) => {
    const req = { method: "GET", path, hostname: "localhost", get: (h) => headers[h], acceptsEncodings: () => false };
    const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, vary() { return this; }, type() { return this; }, send: (b) => resolve({ body: String(b), headers: res.headers }) };
    middleware(req, res, () => reject(new Error(`not served: ${path}`)));
  });
  const decoy = await serve("/");
  assert.match(decoy.body, brandRe);
  assert.equal(decoy.headers["Cache-Control"], "no-cache");
  const real = await serve("/", { "X-Requested-With": "XMLHttpRequest" });
  assert.doesNotMatch(real.body, /__fnSwapped/);
  assert.match(real.body, /<script/);
  assert.match(real.body.slice(real.body.indexOf("<script")).split("</script>")[0], /XMLSerializer/, "the DOM cover runs before the page's own scripts");
  const titleOf = (html) => html.match(/<title>([^<]*)<\/title>/)?.[1];
  assert.equal(titleOf(real.body), titleOf(decoy.body), "by default the real page keeps the decoy's title: the tab never changes");
  assert.match(decoy.body.match(/<title>([^<]*)/)[1], brandRe, "the tab starts on the decoy's own title");
  assert.match(decoy.body, /<link rel="icon" href="data:/, "and its own icon, never Shadow's favicon.ico");
  assert.ok(real.body.includes(installed.studyText), "real pages carry the hidden study text, not run through the font cipher");
  const framed = await serve("/", { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "same-origin" });
  assert.doesNotMatch(framed.body, /__fnSwapped/, "Shadow tabs framing its own pages skip the decoy");
  assert.match((await serve("/", { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site" })).body, /__fnSwapped/, "another site framing a page still gets the decoy");
  assert.doesNotMatch((await serve("/sw.js")).body, /__fnSwapped/, "non-HTML files are never swapped");
});

test("with a page pass gate, forged swap headers get the decoy (or 403) until the request holds a pass", needsOps, async () => {
  Object.assign(process.env, { SHADOW_UI_SEED: "decoy", SHADOW_OBFUSCATE: "on" });
  let middleware;
  let holds = false;
  const pass = { check: () => holds };
  installObfuscation({ get() {}, use: (fn) => (middleware = fn) }, { publicPath: fileURLToPath(new URL("../public", import.meta.url)), pass });
  for (const name of ["SHADOW_UI_SEED", "SHADOW_OBFUSCATE"]) delete process.env[name];
  const serve = (path, headers = {}) => new Promise((resolve, reject) => {
    const req = { method: "GET", path, hostname: "localhost", get: (h) => headers[h], acceptsEncodings: () => false };
    const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, vary() { return this; }, type() { return this; },
      send: (b) => resolve({ body: String(b), status: res.statusCode, headers: res.headers }) };
    middleware(req, res, () => reject(new Error(`not served: ${path}`)));
  });
  const decoy = await serve("/");
  assert.match(decoy.body, /passReady\(\)/, "the loader mints a pass before asking for the real page");
  assert.doesNotMatch(decoy.body, /__PASS__/, "pass-client.js is inlined at the marker");
  assert.ok(decoy.body.indexOf("passReady") < decoy.body.indexOf("</script>"), "inside the first script, which dom-cover.js strips");
  const forged = await serve("/", { "X-Requested-With": "XMLHttpRequest" });
  assert.equal(forged.status, 403);
  assert.match(forged.body, brandRe);
  const framed = await serve("/", { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "same-origin" });
  assert.equal(framed.status, 200);
  assert.match(framed.body, brandRe, "a forged frame request gets the decoy");
  holds = true;
  const real = await serve("/", { "X-Requested-With": "XMLHttpRequest" });
  assert.equal(real.status, 200);
  assert.doesNotMatch(real.body, /__fnSwapped/);
  assert.equal(real.headers["Cache-Control"], "private, no-cache", "shared caches must not keep a gated page");
});

test("a missing path gets the decoy site's 404 until the visitor holds a page pass, then Shadow's", needsOps, async () => {
  Object.assign(process.env, { SHADOW_UI_SEED: "decoy", SHADOW_OBFUSCATE: "on", SHADOW_DOMAINS: "mirror.example" });
  let holds = false;
  const pass = { check: () => holds };
  const obfuscation = installObfuscation({ get() {}, use() {} }, { publicPath: fileURLToPath(new URL("../public", import.meta.url)), pass });
  for (const name of ["SHADOW_UI_SEED", "SHADOW_OBFUSCATE", "SHADOW_DOMAINS"]) delete process.env[name];
  const missing = (hostname, headers = {}) => new Promise((resolve) => {
    const req = { method: "GET", path: "/no/such/page", hostname, get: (h) => headers[h] };
    const res = { statusCode: 200, headers: {}, varied: [], contentType: "", status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; },
      vary(h) { this.varied.push(h); return this; }, type(t) { this.contentType = t; return this; },
      send: (b) => resolve({ body: String(b), status: res.statusCode, headers: res.headers, varied: res.varied, type: res.contentType }),
      sendFile: (f) => resolve({ file: f, status: res.statusCode }) };
    obfuscation.notFound(req, res);
  });
  const shadow404 = obfuscation.page("/404.html", "localhost");
  assert.ok(shadow404, "Shadow's own 404 is built");
  for (const host of ["localhost", "mirror.example", "cdn-mirror.example"]) {
    for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }, { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "same-origin" }]) {
      const got = await missing(host, headers);
      assert.equal(got.status, 404);
      assert.equal(got.type, "html");
      assert.equal(got.body, installed.notFound.toString(), `no pass on ${host} with ${JSON.stringify(headers)}: the decoy's 404`);
      assert.notEqual(got.body, shadow404);
      assert.equal(got.headers["Cache-Control"], "private, no-store", "a shared cache must not keep either 404");
      for (const h of ["Cookie", "X-Shadow-Pass"]) assert.ok(got.varied.includes(h), `varies by ${h}`);
    }
  }
  holds = true;
  const real = await missing("localhost");
  assert.equal(real.status, 404);
  assert.equal(real.body, shadow404, "with a valid pass, Shadow's own 404");
  assert.equal(real.headers["Cache-Control"], "private, no-store");
  assert.equal((await missing("mirror.example")).body, obfuscation.page("/404.html", "mirror.example"), "each domain's own Shadow 404");
});

test("without a page pass gate, a missing path gets Shadow's 404 only when asked as Shadow's own pages are", needsOps, async () => {
  Object.assign(process.env, { SHADOW_UI_SEED: "decoy", SHADOW_OBFUSCATE: "on" });
  const obfuscation = installObfuscation({ get() {}, use() {} }, { publicPath: fileURLToPath(new URL("../public", import.meta.url)) });
  for (const name of ["SHADOW_UI_SEED", "SHADOW_OBFUSCATE"]) delete process.env[name];
  const missing = (headers = {}) => new Promise((resolve) => {
    const req = { method: "GET", path: "/nope", hostname: "localhost", get: (h) => headers[h] };
    const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, vary() { return this; }, type() { return this; },
      send: (b) => resolve({ body: String(b), status: res.statusCode }) };
    obfuscation.notFound(req, res);
  });
  const shadow404 = obfuscation.page("/404.html", "localhost");
  assert.equal((await missing()).body, installed.notFound.toString(), "a direct visit gets the decoy's 404");
  assert.equal((await missing({ "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site" })).body, installed.notFound.toString(), "so does another site framing it");
  assert.equal((await missing({ "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "same-origin" })).body, shadow404, "Shadow's own tabs get Shadow's");
});
