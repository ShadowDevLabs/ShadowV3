// Fingerprint shield (public/assets/js/fingerprint-shield.js and its fp-*.js parts).
//
// The unit tests always run. The browser test runs the real server and a proxied fixture page in
// Chrome with the shield off and on; it needs SHADOW_TEST_CHROMIUM=/path/to/chrome and the
// playwright-core package; SHADOW_TEST_OBFUSCATE=1 runs it against the obfuscated production build:
//   SHADOW_TEST_CHROMIUM=$(which google-chrome) node --test test/fingerprint-shield.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { buildProfile } from "../public/assets/js/fp-profile.js";
import { Attribution, FLAG_AT } from "../public/assets/js/fp-attribution.js";
import { Scrubber } from "../public/assets/js/fp-egress.js";
import { workerPreamble } from "../public/assets/js/fp-worker.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------- profile

const CHROME_LINUX = { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36", userAgentData: { brands: [{ brand: "Chromium", version: "158" }, { brand: "Not.A/Brand", version: "24" }] } };
const CHROMEOS = { userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36", userAgentData: { brands: [{ brand: "Google Chrome", version: "157" }] } };
const FIREFOX = { userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0" };
const SAFARI = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15" };

test("profile: any Chromium becomes Chrome on Windows with its own major version", () => {
  for (const [nav, major] of [[CHROME_LINUX, 158], [CHROMEOS, 157]]) {
    const p = buildProfile({ nav });
    assert.equal(p.userAgent, `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`);
    assert.equal(p.platform, "Win32");
    assert.equal(p.uaData.platform, "Windows");
    assert.equal(p.hardwareConcurrency, 8);
    assert.deepEqual([p.screen.width, p.screen.height, p.screen.availHeight], [1920, 1080, 1040]);
  }
});

test("profile: the engine is never faked (Firefox stays Firefox, Safari stays Safari)", () => {
  const ff = buildProfile({ nav: FIREFOX });
  assert.match(ff.userAgent, /Windows NT 10\.0; Win64; x64; rv:150\.0\) Gecko\/20100101 Firefox\/150\.0$/);
  assert.equal(ff.uaData, null);
  assert.equal(ff.oscpu, "Windows NT 10.0; Win64; x64");
  const sf = buildProfile({ nav: SAFARI });
  assert.equal(sf.platform, "MacIntel");
  assert.equal(sf.devicePixelRatio, 2);
});

test("profile: language and timezone follow the exit server", () => {
  const p = buildProfile({ nav: CHROME_LINUX, egress: { timezone: "Europe/Berlin", language: "de-DE" } });
  assert.equal(p.timezone, "Europe/Berlin");
  assert.deepEqual(p.languages, ["de-DE", "de"]);
  assert.equal(p.acceptLanguage, "de-DE,de;q=0.9");
  assert.equal(buildProfile({ nav: CHROME_LINUX }).acceptLanguage, "en-US,en;q=0.9");
});

test("profile: the timer-query extension DrawnApart times GPUs with is never offered", () => {
  const p = buildProfile({ nav: CHROME_LINUX });
  assert.ok(!p.gl.ext1.some((e) => /timer_query/i.test(e)));
  assert.ok(!p.gl.ext2.some((e) => /timer_query/i.test(e)));
});

// ---------------------------------------------------------------------------- attribution

function fakeClient(docUrl = "https://site.example/") {
  return {
    context: { prefix: new URL("https://shadow.test/~/s/") },
    url: new URL(docUrl),
    unrewriteUrl: (u) => decodeURIComponent(String(u).replace("https://shadow.test/~/s/", "")),
  };
}

test("attribution: known vendors are flagged on sight, other scripts by behaviour", () => {
  const a = new Attribution(fakeClient());
  const vendor = a.record("https://fpnpmcdn.fpjs.io/v3/agent.js");
  assert.equal(vendor.flagged, true);
  const tmx = a.record("https://h.online-metrix.net/fp/tags.js?org_id=x");
  assert.equal(tmx.flagged, true);
  const own = a.record("https://site.example/app.js");
  assert.equal(own.flagged, false);
  const families = ["canvas-read", "webgl-renderer", "audio", "fonts", "voices"];
  for (let i = 0; i < FLAG_AT - 1; i++) a.touch(families[i], own);
  assert.equal(own.flagged, false, "one family short of the threshold");
  a.touch(families[FLAG_AT - 1], own);
  assert.equal(own.flagged, true);
});

test("attribution: count families only count once the threshold is reached", () => {
  const a = new Attribution(fakeClient());
  const rec = a.record("https://site.example/x.js");
  for (let i = 0; i < 4; i++) a.count("navigator", 5, rec);
  assert.ok(!rec.families.has("navigator"));
  a.count("navigator", 5, rec);
  assert.ok(rec.families.has("navigator"));
});

test("attribution: a script flagged in one document is flagged in the next (iframes)", () => {
  const shared = new Map();
  const a = new Attribution(fakeClient(), { shared });
  const rec = a.record("https://site.example/fp.js");
  a.flag(rec, "test");
  const b = new Attribution(fakeClient("about:blank"), { shared });
  assert.equal(b.record("https://site.example/fp.js?v=2").flagged, true);
});

test("attribution: a document served by a vendor flags everything in it", () => {
  const a = new Attribution(fakeClient("https://h.online-metrix.net/fp/clear.png"));
  assert.equal(a.record("https://h.online-metrix.net/inline").flagged, true);
});

test("attribution: analytics tags get the probes but don't switch on hot-path checks", () => {
  const a = new Attribution(fakeClient());
  const ga = a.record("https://www.google-analytics.com/analytics.js");
  assert.equal(ga.flagged, true);
  assert.equal(ga.light, true);
  assert.equal(a.hotCount, 0);
  assert.equal(a.maybeTracker(), false);
  const fp = a.record("https://fpnpmcdn.fpjs.io/agent.js");
  assert.equal(fp.light, false);
  assert.equal(a.hotCount, 1);
});

test("attribution: modes", () => {
  const all = new Attribution(fakeClient(), { mode: "all" });
  assert.equal(all.maybeTracker(), true);
  const none = new Attribution(fakeClient(), { mode: "none" });
  assert.equal(none.maybeTracker(), false);
  const smart = new Attribution(fakeClient());
  assert.equal(smart.maybeTracker(), false, "no stack walk while nothing is flagged");
});

// ---------------------------------------------------------------------------- egress scrubber

function withBrowserGlobals(fn) {
  const saved = {};
  const set = (k, v) => {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  set("navigator", { userAgent: CHROME_LINUX.userAgent, platform: "Linux x86_64", languages: ["es-MX", "es"], language: "es-MX" });
  set("screen", { width: 2560, height: 1440, colorDepth: 30 });
  set("document", { createElement: () => ({ getContext: () => null }) });
  try {
    return fn();
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
}

function fakeShield() {
  return { profile: buildProfile({ nav: CHROME_LINUX, egress: { timezone: "Europe/Berlin" } }), realTimezone: "America/Indiana/Indianapolis", timezoneMode: "smart", debug: false, report() {} };
}

test("scrubber: real values leave as the profile's, in every encoding", async () => {
  await withBrowserGlobals(async () => {
    const s = new Scrubber(fakeShield());
    const props = {
      url: new URL("https://t.example/c?tz=America%2FIndiana%2FIndianapolis&sr=2560x1440&ul=es-MX,es&x=12560x14400"),
      init: {
        headers: [["x-tz", "America/Indiana/Indianapolis"], ["cookie", "tz=America/Indiana/Indianapolis"]],
        // Escaped slashes, as PHP's json_encode and some SDKs write them.
        body: `{"tz":"America\\/Indiana\\/Indianapolis","ua":${JSON.stringify(CHROME_LINUX.userAgent)},"p":"Linux x86_64"}`,
      },
    };
    const hits = await s.request(props);
    assert.ok(hits >= 7, `replaced ${hits}`);
    assert.equal(props.url.searchParams.get("tz"), "Europe/Berlin");
    assert.equal(props.url.searchParams.get("sr"), "1920x1080");
    assert.equal(props.url.searchParams.get("ul"), "en-US,en");
    assert.equal(props.url.searchParams.get("x"), "12560x14400", "values inside longer tokens are left alone");
    assert.equal(props.init.headers[0][1], "Europe/Berlin");
    assert.equal(props.init.headers[1][1], "tz=America/Indiana/Indianapolis", "cookies are never touched");
    const body = JSON.parse(props.init.body);
    assert.equal(body.tz, "Europe/Berlin");
    assert.match(body.ua, /Windows NT 10\.0/);
    assert.equal(body.p, "Win32");
  });
});

test("scrubber: binary bodies pass untouched, text bytes are rewritten", async () => {
  await withBrowserGlobals(async () => {
    const s = new Scrubber(fakeShield());
    const bin = new Uint8Array([0xff, 0xfe, 0x00, 0x41]);
    const p1 = { url: "https://t.example/", init: { body: bin } };
    await s.request(p1);
    assert.equal(p1.init.body, bin);
    const p2 = { url: "https://t.example/", init: { body: new TextEncoder().encode("zone=America/Indiana/Indianapolis") } };
    await s.request(p2);
    assert.equal(new TextDecoder().decode(p2.init.body), "zone=Europe/Berlin");
  });
});

// ---------------------------------------------------------------------------- worker preamble

test("worker preamble: profile values with native-looking getters", () => {
  const profile = buildProfile({ nav: CHROME_LINUX });
  class WorkerNavigator {}
  for (const [k, v] of Object.entries({ userAgent: CHROME_LINUX.userAgent, platform: "Linux x86_64", hardwareConcurrency: 16, deviceMemory: 32, language: "es-MX", languages: ["es-MX"], appVersion: "x" }))
    Object.defineProperty(WorkerNavigator.prototype, k, { get: { [k]() { return v; } }[k], configurable: true, enumerable: true });
  const ctx = vm.createContext({ WorkerNavigator, Intl, Date, Number, Proxy, Reflect, Object, Function, Array, Set, WeakMap, WeakSet, Math, String, JSON, console });
  ctx.self = ctx;
  vm.runInContext(workerPreamble(profile, { timezone: "Europe/Berlin" }), ctx);
  const nav = new WorkerNavigator();
  const out = vm.runInContext(
    `const n = new WorkerNavigator(); const d = Object.getOwnPropertyDescriptor(WorkerNavigator.prototype, "platform");
     ({ ts: Function.prototype.toString.call(d.get), name: d.get.name, tsts: Function.prototype.toString.call(Function.prototype.toString), offset: new Date(Date.UTC(2026, 0, 15)).getTimezoneOffset(), locale: new Intl.DateTimeFormat().resolvedOptions().locale })`,
    ctx,
  );
  assert.equal(nav.platform, "Win32");
  assert.equal(nav.hardwareConcurrency, 8);
  assert.equal(nav.deviceMemory, 8);
  assert.equal(nav.userAgent, profile.userAgent);
  assert.equal(out.ts, "function get platform() { [native code] }");
  assert.equal(out.name, "get platform");
  assert.equal(out.tsts, "function toString() { [native code] }");
  assert.equal(out.offset, -60, "Berlin in January");
  assert.equal(out.locale, "en-US");
});

// ---------------------------------------------------------------------------- browser

const fixtureDir = join(root, "test", "fixtures", "fingerprint-shield");
function startFixture() {
  const received = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/collect") {
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push({ query: url.search, body });
      return void res.writeHead(204).end();
    }
    const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1).replace(/\.js$/, ".script");
    try {
      const data = await readFile(join(fixtureDir, name.replace(/[^\w.-]/g, "")));
      res.writeHead(200, { "content-type": name.endsWith(".script") ? "text/javascript" : "text/html" }).end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, received })));
}

const chrome = process.env.SHADOW_TEST_CHROMIUM;
const playwright = chrome ? await import("playwright-core").catch(() => null) : null;

test("browser: a proxied page with the shield off and on", { skip: !chrome ? "set SHADOW_TEST_CHROMIUM" : !playwright ? "needs playwright-core" : false, timeout: 240000 }, async () => {
  const fixture = await startFixture();
  const port = 9300 + Math.floor(Math.random() * 500);
  // SHADOW_TEST_OBFUSCATE=1 runs the production build (minified, renamed, randomized paths) instead.
  const entry = process.env.SHADOW_TEST_OBFUSCATE === "1" ? "index.js" : "dev.js";
  const shadow = spawn(process.execPath, [entry, String(port)], { cwd: root, env: { ...process.env, WISP_ALLOW_PRIVATE: "1", SHADOW_EGRESS_TZ: "Europe/Berlin" }, stdio: "ignore" });
  const browser = await playwright.chromium.launch({ executablePath: chrome });
  try {
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch(`http://localhost:${port}/v1/api/egress`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    const run = async (on, path = "/", global = "__tracker") => {
      const ctx = await browser.newContext({ timezoneId: "America/Indiana/Indianapolis", locale: "es-MX", viewport: { width: 1366, height: 768 }, screen: { width: 1366, height: 768 } });
      const page = await ctx.newPage();
      await page.goto(`http://localhost:${port}/`);
      await page.evaluate(async (on) => {
        await new Promise((res, rej) => {
          const q = indexedDB.open("settingsDB", 1);
          q.onupgradeneeded = (e) => e.target.result.createObjectStore("shadow-settings");
          q.onsuccess = (e) => {
            const tx = e.target.result.transaction("shadow-settings", "readwrite");
            tx.objectStore("shadow-settings").put(on, "fingerprint-shield");
            tx.oncomplete = res;
            tx.onerror = rej;
          };
        });
      }, on);
      await page.reload();
      await page.waitForFunction(() => window.tabs?.createTab, null, { timeout: 30000 });
      fixture.received.length = 0;
      await page.evaluate((u) => window.tabs.createTab(u), `http://127.0.0.1:${fixture.port}${path}`);
      const handle = await page.waitForFunction(
        (global) => {
          for (const f of document.querySelectorAll("iframe"))
            try {
              const w = f.contentWindow;
              if (w?.[global]) return { site: w.__site, tracker: w[global] };
            } catch {}
          return null;
        },
        global,
        { timeout: 60000 },
      );
      const result = await handle.jsonValue();
      await page.waitForTimeout(500);
      result.received = fixture.received.slice();
      await ctx.close();
      return result;
    };

    const off = await run(false);
    assert.ok(!off.tracker.error, off.tracker.error);
    assert.equal(off.tracker.nav.platform, "Linux x86_64");
    assert.equal(off.tracker.tz, "America/Indianapolis");

    const on = await run(true);
    const t = on.tracker;
    assert.ok(!t.error, t.error);
    // The site's own code keeps the real timezone; the tracker gets the exit's, everywhere it looks.
    assert.equal(on.site.tz, "America/Indianapolis");
    assert.equal(t.tz, "Europe/Berlin");
    assert.equal(t.offset, -60);
    assert.match(t.dateStr, /GMT\+0100 \(Central European Standard Time\)$/);
    assert.equal(t.iframe[3], "Europe/Berlin");
    assert.equal(t.worker[4], "Europe/Berlin");
    // Uniform profile, in the window, its iframe and its worker.
    assert.equal(t.nav.platform, "Win32");
    assert.equal(t.nav.hw, 8);
    assert.equal(t.nav.langs, "en-US,en");
    assert.equal(t.uad.platform, "Windows");
    assert.deepEqual(t.screen.slice(0, 6), [1920, 1080, 1920, 1040, 24, 1]);
    assert.deepEqual([t.iframe[0], t.iframe[1], t.iframe[2]], [8, "Win32", 1920]);
    assert.deepEqual([t.worker[0], t.worker[1], t.worker[6]], [8, "Win32", 8]);
    assert.match(t.worker[2], /Windows NT 10\.0/);
    // Letterboxed to 200x100 steps.
    assert.equal(t.inner[0] % 200, 0);
    assert.equal(t.inner[1] % 100, 0);
    // Read-back and probes.
    assert.notEqual(t.canvas, off.tracker.canvas);
    assert.equal(t.visibleCanvasReal, true);
    assert.equal(t.gl[1], "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)");
    assert.equal(t.gl[4], true, "no GPU timer queries");
    assert.ok(off.tracker.fonts.length > 0);
    assert.deepEqual(t.fonts, []);
    assert.equal(t.localFace, "error");
    assert.notEqual(t.audio, off.tracker.audio);
    assert.equal(t.audioRate, 48000);
    assert.equal(t.mq[0], true, "(device-width: 1920px)");
    assert.equal(t.keyboard, "NotAllowedError");
    assert.equal(t.ice, 0);
    // Nothing looks tampered with.
    assert.equal(t.lies.uaGetter, "function get userAgent() { [native code] }");
    assert.equal(t.lies.toDataURL, "function toDataURL() { [native code] }");
    assert.equal(t.lies.getTimezoneOffset, "function getTimezoneOffset() { [native code] }");
    assert.equal(t.lies.toStringOfToString, "function toString() { [native code] }");
    assert.equal(t.lies.navOwnKeys, 0);
    assert.equal(t.lies.toDataURLHasPrototype, false);
    assert.equal(t.iframe[4], "function get platform() { [native code] }");
    assert.equal(t.worker[5], "function get platform() { [native code] }");
    // What left: the analytics tag read the real zone and screen, the scrubber sent the profile's.
    const analytics = on.received.find((r) => r.query.includes("src=analytics"));
    assert.ok(analytics, "analytics beacon arrived");
    assert.match(analytics.query, /tz=Europe%2FBerlin/);
    assert.match(analytics.query, /sr=1920x1080/);
    assert.doesNotMatch(analytics.body, /Indianapolis|1366x768/);
    assert.ok(!on.received.some((r) => /Indianapolis|Linux x86_64/.test(r.query + r.body)));

    // An ordinary site behaves the same with the shield on.
    const plain = (await run(false, "/benign.html", "__benign")).tracker;
    const shielded = (await run(true, "/benign.html", "__benign")).tracker;
    assert.ok(!plain.error, plain.error);
    assert.ok(!shielded.error, shielded.error);
    assert.deepEqual(shielded, plain);
    assert.equal(plain.worker, 42);
    assert.equal(plain.moduleWorker, 5);
    assert.equal(plain.glCompute, "10,20,30,255", "texture read-back (GPU compute) is real");
    assert.equal(plain.audioDecoded, 0.25, "decoded-audio renders are real");
    assert.equal(plain.visibleCanvas, "204,0,0,255", "a canvas on screen reads back real");
    assert.deepEqual(plain.dateLocal, [2026, 5, 15, 13, 45]);
    assert.equal(plain.dateIdentity, true);
    assert.equal(plain.intlIdentity, true);
  } finally {
    await browser.close();
    shadow.kill();
    fixture.server.close();
  }
});
