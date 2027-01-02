import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { stompLayout } from "../src/server/stomp.mjs";

const namer = (seed) => (label, length) => {
  const bytes = crypto.createHmac("sha256", seed).update(label).digest();
  let out = "abcdefghijklmnopqrstuvwxyz"[bytes[0] % 26];
  for (let i = 1; out.length < length; i++) out += "abcdefghijklmnopqrstuvwxyz0123456789"[bytes[i] % 36];
  return out;
};

test("plain STomp layout serves the dist names under /stomp/", () => {
  const { directory, client, files } = stompLayout();
  assert.equal(directory, "/stomp/");
  assert.deepEqual(client.assets, {});
  for (const name of ["serviceWorker.js", "core.wasm", "controller.mjs", "transport.mjs", "epoxy.mjs", "h3/stomp_h3.js", "h3/client.js", "h3/stomp_h3_bg.wasm", "epoxy.wasm", "epoxy-simd.wasm", "injectDocument.js", "transportWorker.js"])
    assert.ok(files.has(name), name);
  assert.ok(!files.has("k3v9.html"), "the call page is the service worker's");
  for (const entry of files.values()) assert.ok(existsSync(entry.file), entry.file);
});

test("seeded STomp layout: its own directory, distinct neutral names, stable per seed", () => {
  const taken = new Set(["assets", "pages"]);
  const a = stompLayout(namer("one"), taken);
  const b = stompLayout(namer("one"), taken);
  const c = stompLayout(namer("two"), taken);
  assert.deepEqual(a.client, b.client);
  assert.notEqual(a.directory, c.directory);
  assert.match(a.directory, /^\/[a-z][a-z0-9]{5}\/$/);
  assert.ok(!taken.has(a.directory.slice(1, -1)));
  const names = [...Object.values(a.client.assets), a.client.controller, a.client.transport];
  assert.equal(new Set(names).size, names.length, "every file its own name");
  for (const name of names) assert.match(name, /^[a-z][a-z0-9]{9}\.(js|wasm|json|html|bin)$/);
  assert.match(a.client.error, /^\$[a-z][a-z0-9]{8}$/);
  // The renamed epoxy module asks for its renamed wasm files.
  const named = (key) => [...a.files].find(([, e]) => e.key === key)[0];
  const epoxy = a.files.get(named("epoxy")).body();
  const wasm = [...a.files].filter(([, e]) => e.key === "epoxyWasm" || e.key === "epoxySimd").map(([n]) => n);
  assert.equal(wasm.length, 2);
  for (const name of wasm) assert.ok(epoxy.includes(`"${name}"`), name);
  assert.ok(!/"epoxy(-simd)?\.wasm"/.test(epoxy));
  // Shadow's transport and WebTransport modules import the others by their seeded paths, and STomp's
  // scripts look for the WebTransport module at its seeded name.
  const transport = a.files.get(a.client.transport).body();
  assert.ok(transport.includes(`"${a.directory}${named("epoxy")}"`));
  const h3 = a.files.get(named("h3")).body();
  for (const key of ["transport", "h3Client", "h3Wasm"]) assert.ok(h3.includes(`"${a.directory}${named(key)}"`), key);
  for (const text of [transport, h3]) assert.doesNotMatch(text, /"shadow:|stomp/i);
  // A session with a thread of its own gets the page's port.
  assert.match(a.files.get(named("transportWorker")).body(), /^self\.gameThreads=1;[^]*,(\w+)\.serve\?\1\.serve\((\w+)\):\w+\(\1,\2\),\[\{result:"success"/);
  for (const key of ["transportWorker", "controller"]) {
    const text = a.files.get(named(key)).body();
    assert.ok(text.includes(named("h3")) && !text.includes("h3/stomp_h3.js"), key);
  }
});

test("SHADOW_STOMP settings reach the page", () => {
  const saved = { ...process.env };
  try {
    process.env.SHADOW_STOMP = "off";
    process.env.SHADOW_STOMP_HOSTS = "roblox.com, Example.ORG ,bad host";
    process.env.SHADOW_STOMP_DIAL = "0";
    const { client } = stompLayout();
    assert.equal(client.off, true);
    assert.deepEqual(client.hosts, ["roblox.com", "example.org"]);
    assert.equal(client.dial, false);
  } finally {
    for (const key of ["SHADOW_STOMP", "SHADOW_STOMP_HOSTS", "SHADOW_STOMP_DIAL"]) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
