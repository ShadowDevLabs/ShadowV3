import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import express from "express";
import { createPagePass, leadingZeroBits, ipScope } from "../src/server/page-pass.mjs";

// The browser solver, run in a sandbox with just enough of the page around it.
function clientSolver() {
  const src = readFileSync(new URL("../src/server/pass-client.js", import.meta.url), "utf8");
  const coreSrc = src.slice(src.indexOf("function core()"), src.indexOf("  function pow("));
  return vm.runInNewContext(`(${coreSrc.trim()})()`, {});
}

test("the browser SHA-256 agrees with node's and finds valid nonces", () => {
  const solve = clientSolver();
  for (const prefix of ["", "a", "x".repeat(54), "y".repeat(55), "z".repeat(63), "1700000000000.18.1.abcdefghijklmnop.ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef:"]) {
    const n = solve(prefix, 10, 0, 1, 1e7);
    assert.ok(n !== null);
    assert.ok(leadingZeroBits(crypto.createHash("sha256").update(prefix + n).digest()) >= 10, `prefix length ${prefix.length}`);
    // and the nonce before it really failed (it returns the first hit)
    if (Number(n) > 0) assert.ok(leadingZeroBits(crypto.createHash("sha256").update(prefix + (Number(n) - 1)).digest()) < 10);
  }
});

test("ipScope groups IPv4 by /24 and IPv6 by /64", () => {
  assert.equal(ipScope("203.0.113.7"), ipScope("::ffff:203.0.113.200"));
  assert.notEqual(ipScope("203.0.113.7"), ipScope("203.0.114.7"));
  assert.equal(ipScope("2001:db8:1:2::5"), ipScope("2001:db8:1:2:aa::9"));
});

async function serve(pass) {
  const app = express();
  app.set("trust proxy", true);
  pass.routes(app);
  app.get("/real", (req, res) => res.status(pass.check(req) ? 200 : 403).end());
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => server.close() };
}

const solveFor = (ch) => clientSolver()(ch.c + ":", ch.bits, 0, 1, 1e9);
const post = (base, body, headers = {}) => fetch(base + "/v1/api/session", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

test("PoW only: challenge, solve, cookie, and the cookie is bound to UA and address range", async () => {
  const pass = createPagePass({ env: { SHADOW_PASS_SECRET: "s", SHADOW_PASS_BITS: "12" } });
  const { base, close } = await serve(pass);
  try {
    const ua = { "User-Agent": "test-browser", "X-Forwarded-For": "198.51.100.4" };
    assert.equal((await fetch(base + "/real", { headers: ua })).status, 403);
    const ch = await (await fetch(base + "/v1/api/session", { headers: ua })).json();
    assert.equal(ch.bits, 12);
    assert.equal(ch.captcha, null);
    const n = solveFor(ch);
    const ok = await post(base, { c: ch.c, n }, ua);
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get("set-cookie").split(";")[0];
    assert.match(ok.headers.get("set-cookie"), /HttpOnly/i);
    assert.equal((await fetch(base + "/real", { headers: { ...ua, Cookie: cookie } })).status, 200);
    assert.equal((await fetch(base + "/real", { headers: { ...ua, "X-Forwarded-For": "198.51.100.250", Cookie: cookie } })).status, 200, "same /24");
    assert.equal((await fetch(base + "/real", { headers: { ...ua, "X-Forwarded-For": "192.0.2.1", Cookie: cookie } })).status, 403, "other network");
    assert.equal((await fetch(base + "/real", { headers: { ...ua, "User-Agent": "curl", Cookie: cookie } })).status, 403, "other UA");
    assert.equal((await post(base, { c: ch.c, n }, ua)).status, 403, "a challenge is spent once");
    const other = await (await fetch(base + "/v1/api/session", { headers: { ...ua, "X-Forwarded-For": "192.0.2.1" } })).json();
    assert.equal((await post(base, { c: other.c, n: solveFor(other) }, ua)).status, 403, "challenges are bound to the address range");
    assert.deepEqual(await (await fetch(base + "/v1/api/session", { headers: { ...ua, Cookie: cookie } })).json(), { ok: true });
  } finally { close(); }
});

test("expired challenges and forged ones are refused", async () => {
  let t = 1_000_000;
  const pass = createPagePass({ env: { SHADOW_PASS_SECRET: "s", SHADOW_PASS_BITS: "8" }, now: () => t });
  const { base, close } = await serve(pass);
  try {
    const ch = await (await fetch(base + "/v1/api/session")).json();
    const n = solveFor(ch);
    const parts = ch.c.split(".");
    parts[1] = "1"; // lower the difficulty
    assert.equal((await post(base, { c: parts.join("."), n: "0" })).status, 403);
    t += 121_000;
    assert.equal((await post(base, { c: ch.c, n })).status, 403);
  } finally { close(); }
});

test("CAPTCHA: token verified server-side; a missing one fails unless the harder no-CAPTCHA proof is allowed", async () => {
  const calls = [];
  const verifyFetch = async (url, { body }) => {
    calls.push([url, Object.fromEntries(body)]);
    const good = body.get("response") === "good";
    return new Response(JSON.stringify({ success: good, action: "page", hostname: "127.0.0.1" }));
  };
  const env = { SHADOW_PASS_SECRET: "s", SHADOW_PASS_BITS: "8", SHADOW_PASS_CAPTCHA: "turnstile", SHADOW_TURNSTILE_SITE_KEY: "site", SHADOW_TURNSTILE_SECRET_KEY: "secret" };
  let { base, close } = await serve(createPagePass({ env, verifyFetch }));
  try {
    let ch = await (await fetch(base + "/v1/api/session")).json();
    assert.deepEqual(ch.captcha, { provider: "turnstile", sitekey: "site" });
    assert.equal(ch.fallback, false);
    assert.equal((await post(base, { c: ch.c, n: solveFor(ch), t: "bad" })).status, 403);
    ch = await (await fetch(base + "/v1/api/session")).json();
    assert.equal((await post(base, { c: ch.c, n: solveFor(ch) })).status, 403);
    ch = await (await fetch(base + "/v1/api/session?nocap=1")).json();
    assert.ok(ch.captcha, "no fallback configured: nocap is ignored");
    ch = await (await fetch(base + "/v1/api/session")).json();
    assert.equal((await post(base, { c: ch.c, n: solveFor(ch), t: "good" })).status, 200);
    assert.equal(calls.at(-1)[1].secret, "secret");
  } finally { close(); }

  ({ base, close } = await serve(createPagePass({ env: { ...env, SHADOW_PASS_NOCAPTCHA_BITS: "10" }, verifyFetch })));
  try {
    const ch = await (await fetch(base + "/v1/api/session?nocap=1")).json();
    assert.equal(ch.captcha, null);
    assert.equal(ch.bits, 10);
    assert.equal((await post(base, { c: ch.c, n: solveFor(ch) })).status, 200);
  } finally { close(); }

  const down = async () => { throw Error("offline"); };
  ({ base, close } = await serve(createPagePass({ env, verifyFetch: down })));
  try {
    const ch = await (await fetch(base + "/v1/api/session")).json();
    assert.equal((await post(base, { c: ch.c, n: solveFor(ch), t: "anything" })).status, 200, "fails open on a provider outage by default");
  } finally { close(); }
  ({ base, close } = await serve(createPagePass({ env: { ...env, SHADOW_PASS_CAPTCHA_FAIL_OPEN: "off" }, verifyFetch: down })));
  try {
    const ch = await (await fetch(base + "/v1/api/session")).json();
    assert.equal((await post(base, { c: ch.c, n: solveFor(ch), t: "anything" })).status, 403);
  } finally { close(); }
});

test("SHADOW_PAGE_PASS=off disables it and bad settings fail at startup", () => {
  assert.equal(createPagePass({ env: { SHADOW_PAGE_PASS: "off" } }), null);
  assert.throws(() => createPagePass({ env: { SHADOW_PASS_SECRET: "s", SHADOW_PASS_BITS: "40" } }));
  assert.throws(() => createPagePass({ env: { SHADOW_PASS_SECRET: "s", SHADOW_PASS_CAPTCHA: "hcaptcha" } }));
});
