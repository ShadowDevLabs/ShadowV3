import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { patchRuntime } from "../src/server/runtime-patches.mjs";

const require = createRequire(import.meta.url);
const scramjet = join(require("@mercuryworkshop/scramjet/path").scramjetPath, "scramjet.js");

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
