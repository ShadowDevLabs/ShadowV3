import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import { devAccounts } from "../src/server/dev-accounts.mjs";

test("dev accounts: the page loads, anyone can sign in, and linking Discord gives Premium", async (t) => {
  const server = express().use(devAccounts({})).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const base = `http://127.0.0.1:${server.address().port}/v1/api/account`;
  let cookie = "";
  const ask = async (path, body) => {
    const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return res;
  };
  const json = async (...args) => (await ask(...args)).json();

  // Both throw when account.html or account.js changed in a way dev-accounts.mjs has to follow.
  assert.match(await (await ask("/start")).text(), /dev\/account\.js/);
  assert.match(await (await ask("/dev/account.js")).text(), /account\/dev" \+ path/);

  assert.equal((await ask("/dev/status", {})).status, 401);
  assert.deepEqual(await json("/me"), { signedIn: false });
  assert.equal((await ask("/dev/login", { name: "no spaces" })).status, 400);
  await ask("/dev/login", { name: "tester", password: "x" });
  assert.equal((await json("/me")).name, "tester");
  assert.equal((await json("/ads")).showAds, true);
  await ask("/dev/discord/start", {});
  assert.equal((await json("/premium")).owned, true);
  assert.equal((await json("/ads")).showAds, false);
  await ask("/dev/logout", {});
  assert.equal((await json("/me")).signedIn, false);

  for (const [query, premium] of [["premium", true], ["free", false]]) {
    const res = await fetch(`${root}/?${query}`, { redirect: "manual" });
    assert.equal(res.headers.get("location"), "/");
    cookie = res.headers.get("set-cookie").split(";")[0];
    assert.equal((await json("/me")).premium, premium);
    assert.equal((await (await ask("/dev/status", {})).json()).missing.length > 0, !premium, "what Premium would add");
  }
});

test("npm run dev uses dummy accounts even with a server's SHADOW_ACCOUNT_ORIGIN", async (t) => {
  const port = 47611;
  const child = spawn(process.execPath, ["dev.js", String(port)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "ignore",
    env: { ...process.env, SHADOW_ACCOUNT_ORIGIN: "https://login.example.com", SHADOW_DEV_ACCOUNTS: "", SHADOW_INVIDIOUS: "off", SHADOW_WORKERS: "1" },
  });
  t.after(() => child.kill());
  let config;
  for (let n = 0; !config && n < 120; n++) {
    config = await fetch(`http://localhost:${port}/v1/api/account/enabled`).then((r) => r.json()).catch(() => null);
    if (!config) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(config?.enabled, true);
});
