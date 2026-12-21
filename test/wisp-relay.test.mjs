import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DECOY_STYLES, registeredRelay, relayHost, renderCaddy, renderDecoy, secretPath } from "../scripts/wisp-relay.mjs";

test("relayHost takes hostnames and wss URLs, refuses the rest", () => {
  assert.equal(relayHost("Relay.Example.com."), "relay.example.com");
  assert.equal(relayHost("wss://relay.example.com/abc/"), "relay.example.com");
  for (const bad of ["", "localhost", "1.2.3.4", "-a.example.com", "a..b.com", null]) assert.equal(relayHost(bad), undefined, String(bad));
});

test("secret paths are random, URL-safe and end in a slash", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const p = secretPath();
    assert.match(p, /^\/[A-Za-z0-9_-]{12}\/$/);
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});

test("a registered bare hostname becomes its secret URL; full URLs and unknown hosts are left alone", () => {
  const state = { relays: { "relay.example.com": { path: "/Xy3_k9Qa-L2m/" } } };
  assert.equal(registeredRelay("relay.example.com", state), "wss://relay.example.com/Xy3_k9Qa-L2m/");
  assert.equal(registeredRelay("RELAY.example.com/", state), "wss://relay.example.com/Xy3_k9Qa-L2m/");
  assert.equal(registeredRelay("wss://relay.example.com/", state), undefined);
  assert.equal(registeredRelay("relay.example.com/other/", state), undefined);
  assert.equal(registeredRelay("other.example.com", state), undefined);
});

test("Caddy config: upgrades on the secret and retired paths go to Wisp, everything else to the decoy", () => {
  const state = {
    relays: {
      "relay.example.com": { path: "/NEWpath123_/", retired: [{ path: "/OLDpath123_/" }] },
      "b.example.net": { path: "/bbbbbbbbbbbb/" },
    },
  };
  const text = renderCaddy(state, { upstream: "127.0.0.1:6001", decoyRoot: "/var/www/relay-decoys" });
  const block = text.slice(text.indexOf("relay.example.com {"));
  for (const p of ["/NEWpath123_/", "/OLDpath123_/"]) {
    assert.ok(block.includes(`path ${p}*`));
    assert.ok(block.includes(`uri strip_prefix ${p.slice(0, -1)}\n`));
  }
  assert.equal((block.match(/header_regexp Upgrade \(\?i\)\^websocket\$/g) ?? []).length, 2);
  assert.equal((block.match(/method CONNECT/g) ?? []).length, 2);
  assert.equal((block.match(/header_up X-Forwarded-For \{client_ip\}/g) ?? []).length, 4);
  assert.ok(block.includes("root * /var/www/relay-decoys/relay.example.com"));
  assert.ok(block.includes("handle_errors 404"));
  // Braces balance, and b.example.net sorts first.
  assert.equal((text.match(/{/g) ?? []).length, (text.match(/}/g) ?? []).length);
  assert.ok(text.indexOf("b.example.net {") < text.indexOf("relay.example.com {"));
});

test("decoys: every style renders, gives nothing away, and differs between hosts", () => {
  const pages = [];
  for (const style of DECOY_STYLES) {
    const { files } = renderDecoy(style);
    assert.deepEqual(Object.keys(files).sort(), ["404.html", "index.html", "robots.txt"]);
    for (const text of Object.values(files)) assert.doesNotMatch(text, /wisp|shadow|proxy|scramjet|relay|phantom/i);
    pages.push(files["index.html"]);
  }
  assert.equal(new Set(pages).size, DECOY_STYLES.length);
  const many = new Set(Array.from({ length: 20 }, () => renderDecoy("soon").files["index.html"]));
  assert.ok(many.size > 5);
});

test("CLI: add, rotate, prune and urls keep state, Caddy file and decoys in step", () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-"));
  const env = {
    ...process.env,
    PATH: "/usr/bin:/bin",
    SHADOW_RELAY_STATE: join(dir, "relays.json"),
    SHADOW_RELAY_CADDY: join(dir, "relays.caddy"),
    SHADOW_RELAY_DECOYS: join(dir, "decoys"),
  };
  const run = (...a) => execFileSync(process.execPath, ["scripts/wisp-relay.mjs", ...a, "--no-reload"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  run("add", "relay.example.com", "b.example.net");
  const state = JSON.parse(readFileSync(env.SHADOW_RELAY_STATE, "utf8"));
  const first = state.relays["relay.example.com"].path;
  assert.notEqual(first, state.relays["b.example.net"].path);
  assert.deepEqual(readdirSync(env.SHADOW_RELAY_DECOYS).sort(), ["b.example.net", "relay.example.com"]);
  assert.ok(readFileSync(env.SHADOW_RELAY_CADDY, "utf8").includes(`path ${first}*`));

  run("rotate", "relay.example.com");
  const rotated = JSON.parse(readFileSync(env.SHADOW_RELAY_STATE, "utf8")).relays["relay.example.com"];
  assert.notEqual(rotated.path, first);
  assert.ok(readFileSync(env.SHADOW_RELAY_CADDY, "utf8").includes(`path ${first}*`), "old path kept until prune");

  run("prune", "relay.example.com");
  assert.ok(!readFileSync(env.SHADOW_RELAY_CADDY, "utf8").includes(`path ${first}*`));

  const urls = execFileSync(process.execPath, ["scripts/wisp-relay.mjs", "urls", "relay.example.com"], { env, encoding: "utf8" }).trim();
  assert.equal(urls, `wss://relay.example.com${rotated.path}`);
});
