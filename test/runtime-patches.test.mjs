import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { patchRuntime } from "../src/server/runtime-patches.mjs";

const require = createRequire(import.meta.url);
const scramjet = join(require("@mercuryworkshop/scramjet/path").scramjetPath, "scramjet.js");

test("runtime patch targets still match the vendored bundles exactly once", () => {
  const controllerPath = require("@mercuryworkshop/scramjet-controller/path").controllerPath;
  for (const [url, path] of [
    ["/scramjet/scramjet.js", scramjet],
    ["/controller/controller.inject.js", join(controllerPath, "controller.inject.js")],
    ["/controller/controller.api.js", join(controllerPath, "controller.api.js")],
  ]) assert.doesNotThrow(() => patchRuntime(url, readFileSync(path, "utf8")), url);
});

function srcdocMetadata(meta) {
  const text = patchRuntime("/scramjet/scramjet.js", readFileSync(scramjet, "utf8"));
  const start = text.indexOf("fn:(e,t,r)=>(0,i.Qs)(e,t,{origin:");
  const end = text.indexOf(',srcdoc:["iframe"]', start);
  assert.ok(start > 0 && end > start, "srcdoc rewrite rule not found in scramjet.js");
  const rewrite = new Function("i", "a", `return (${text.slice(start + 3, end)});`)(
    { Qs: (_html, _context, metadata) => metadata },
    { xP: URL },
  );
  return rewrite("<p>child</p>", {}, meta);
}

test("srcdoc preserves its container's full base URL for relative resources", () => {
  const meta = {
    origin: new URL("https://example.com/account/login"),
    base: new URL("https://example.com/assets/"),
    initiatorOrigin: "https://example.com",
  };
  const result = srcdocMetadata(meta);
  assert.equal(result.origin.href, meta.origin.href);
  assert.equal(result.base.href, meta.base.href);
  assert.equal(new URL("child.js", result.base).href, "https://example.com/assets/child.js");
  assert.equal(result.initiatorOrigin, meta.initiatorOrigin);
});

test("nested srcdoc accepts an about:srcdoc parent with an inherited base URL", () => {
  const result = srcdocMetadata({
    origin: new URL("about:srcdoc"),
    base: new URL("https://example.com/widgets/"),
  });
  assert.equal(result.origin.href, "about:srcdoc");
  assert.equal(result.base.href, "https://example.com/widgets/");
});

// Scramjet's Storage proxy handler, cut out of the patched bundle and run against a fake Storage.
// In 3.x it sits between "let w=new i.YG;" (the Storage.prototype name snapshot) and ",x=new i.qm".
function storageProxy(origin) {
  const text = patchRuntime("/scramjet/scramjet.js", readFileSync(scramjet, "utf8"));
  const start = text.indexOf("let w=new i.YG;for(let e=t.Storage.prototype;");
  const end = text.indexOf(",x=new i.qm", start);
  assert.ok(start > 0 && end > start, "Storage handler not found in scramjet.js");
  const i = {
    YG: Set, Cw: Object.getPrototypeOf, lK: Reflect.ownKeys, Ze: (a) => a, rF: Reflect.get, lo: Reflect.set,
    fl: Reflect.deleteProperty, FL: Reflect.getOwnPropertyDescriptor, hG: Reflect.defineProperty,
    Yl: (s, p) => s.startsWith(p), kT: (s, n) => s.slice(n),
  };
  class FakeStorage {
    getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; }
    setItem(k, v) { this[k] = String(v); }
    removeItem(k) { delete this[k]; }
  }
  // Scramjet calls native methods as `new e.native.Storage(target).getItem(...)`.
  const ctx = { scopeOrigin: origin, native: { Storage: function (t) { return t; } } };
  const y = () => `${ctx.scopeOrigin}@`;
  const make = new Function("e", "t", "i", "y", `${text.slice(start, end)};return C;`);
  const real = new FakeStorage();
  real.theme = "shadow's own"; // the shell's own key: never visible to the page
  return { real, FakeStorage, proxy: new Proxy(real, make(ctx, { Storage: FakeStorage }, i, y)) };
}

test("proxied localStorage keeps Storage.prototype methods added later and scopes items", () => {
  const { proxy, real, FakeStorage } = storageProxy("https://example.com");
  FakeStorage.prototype.getObject = function (k) { return JSON.parse(this.getItem(k)); };
  proxy.setItem("a", "[1,2]");
  proxy.b = "x";
  assert.deepEqual(proxy.getObject("a"), [1, 2]);
  assert.equal(proxy.a, "[1,2]");
  assert.equal(real["https://example.com@b"], "x");
  assert.equal(proxy.theme, undefined);
  assert.deepEqual(Object.keys(proxy), ["a", "b"]);
});

test("borrowed document.write creates and reuses a writer for its target document", () => {
  const text = patchRuntime("/scramjet/scramjet.js", readFileSync(scramjet, "utf8"));
  const start = text.indexOf("function W(t){let r=e.box.writeRewriters.get(t);");
  const end = text.indexOf('r=(0,l.Arguments)("optional USVString"', start);
  assert.ok(start !== -1 && end > start, "document writer not found in scramjet.js");
  class Writer {
    constructor(context, meta, options) { Object.assign(this, { context, meta, options }); }
  }
  const target = {};
  const child = { context: {}, meta: {}, url: { href: "https://example.com/child/" } };
  const parent = {
    context: {}, meta: {}, url: { href: "https://example.com/parent/" },
    box: { documents: new Map([[target, child]]), writeRewriters: new WeakMap() },
  };
  const getWriter = new Function("e", "n", text.slice(start, end) + ";return W;")(parent, { Kq: Writer });
  const writer = getWriter(target);
  assert.equal(writer.context, child.context);
  assert.equal(writer.meta, child.meta);
  assert.equal(writer.options.source, child.url.href);
  assert.equal(getWriter(target), writer);
  assert.equal(getWriter({}).meta, parent.meta);
});
