// Shadow service worker.
//
// Proxied requests go to the page's Controller for rewriting. Sapphire serves extension files.
// Shadow's own assets are cached stale-while-revalidate, the shell is precached, and pages work offline.
importScripts("/dist/sapphire-sw-router.js");
importScripts("/controller/controller.sw.js");
importScripts("/assets/js/settings_manager_sw.js");
importScripts("/assets/js/history_helper_sw.js");

self.settings = new SettingsManager();
self.history = new HistoryHelper();

// ---------------------------------------------------------------- STomp
// STomp, the engine for Roblox's sites (src/server/stomp.mjs, public/assets/js/stomp-engine.js),
// runs in this worker: one service worker for the origin. Its script registers listeners like a
// worker of its own; they're kept aside here and given only what is STomp's: requests in its
// directory, every message (it ignores what isn't its own), install and activate. Its directory and
// script are this site's (obfuscation.mjs fills them in; plain /stomp/ without it).
const STOMP_SW = ["/stomp/", "serviceWorker.js"];
const stompListeners = { fetch: [], message: [], install: [], activate: [] };
self.__shadowStompScope = new URL(STOMP_SW[0], self.location.origin).href; // its scope (stomp.mjs)
{
  const own = Object.getOwnPropertyDescriptor(self, "addEventListener");
  self.addEventListener = function (type, listener, options) {
    if (Object.hasOwn(stompListeners, type) && typeof listener === "function") stompListeners[type].push(listener);
    else EventTarget.prototype.addEventListener.call(this, type, listener, options);
  };
  try {
    importScripts(STOMP_SW[0] + STOMP_SW[1]);
  } catch (e) {
    // The shell's STomp then fails its handshake and Roblox goes through Scramjet.
    console.error("[sw] STomp's worker didn't load", e);
    for (const type of Object.keys(stompListeners)) stompListeners[type].length = 0;
  } finally {
    if (own) Object.defineProperty(self, "addEventListener", own);
    else delete self.addEventListener;
  }
}
function toStomp(type, event) {
  for (const listener of stompListeners[type]) {
    try {
      listener.call(self, event);
    } catch (e) {
      console.error(`[sw] STomp's ${type} listener threw`, e);
    }
  }
}
/** A request for STomp: same origin, in its directory (its routes, call pages and files). */
function isStompRequest(url) {
  return stompListeners.fetch.length > 0 && url.origin === self.location.origin && url.pathname.startsWith(STOMP_SW[0]);
}
self.addEventListener("message", (event) => toStomp("message", event));

// Bump to invalidate the static cache when a change can't wait for the background refresh.
const STATIC_CACHE = "shadow-static-v3";
// Shadow's own HTML pages, kept for offline use (network first, see pageRequest()).
const PAGE_CACHE = "shadow-pages-v3";
const CACHEABLE_EXT = /\.(css|js|mjs|png|jpe?g|svg|ico|webp|gif|woff2?|ttf|otf|json|wasm)$/i;
// Never cache: the proxy runtime routes, the live config/transport, API responses.
const NO_CACHE = /^\/(wisp|webclient|epoxy|libcurl|v1\/api)(\/|$)/;

// The dev server (src/server/dev.mjs) serves this file with DEV = true: nothing is cached, so an
// edited file shows on the next reload.
const DEV = false;

function isCacheableStatic(url, request) {
  return (
    !DEV &&
    request.method === "GET" &&
    url.origin === self.location.origin &&
    request.mode !== "navigate" &&
    CACHEABLE_EXT.test(url.pathname) &&
    !NO_CACHE.test(url.pathname)
  );
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((res) => {
      // "private": not for this cache (STomp's files, src/server/stomp.mjs, must match its own worker's build).
      if (res && res.ok && res.type === "basic" && !/\bprivate\b|no-store/i.test(res.headers.get("cache-control") ?? "")) cache.put(request, res.clone());
      return res;
    })
    .catch(() => cached);
  return cached || network;
}

// Fetched at install so the shell works offline from the first visit. Missing entries are skipped.
const PRECACHE_PAGES = [
  "/",
  "/new.html",
  "/history.html",
  "/downloads.html",
  "/home/",
  "/books/",
  "/settings/",
  "/pages/embed/",
  "/pages/new.html",
  "/pages/home.html",
  "/pages/books.html",
  "/pages/history.html",
  "/pages/downloads.html",
  "/pages/settings.html",
];
const PRECACHE_ASSETS = [
  ...["index", "loading", "themes", "shell", "features", "main", "home", "books", "history", "history-page", "settings"].map((n) => `/css/${n}.css`),
  ...[
    "autoblank", "settings", "debugger", "versioncheck", "search", "options", "themes", "tabs", "bookmarks", "sync", "pwa",
    "history_helper", "settings_manager", "extension_ui", "ui", "site-patches", "features", "downloads", "sitesettings",
    "workspaces", "pagetools", "tabgroups", "tabaudio", "main", "history",
  ].map((n) => `/assets/js/${n}.js`),
  "/assets/data/site-patches.json",
  "/books/script.js",
  "/books/data",
  "/home/script.js",
  "/manifest.webmanifest",
  "/favicon.ico",
  "/assets/imgs/icons/logo.png",
  "/assets/imgs/icons/app/icon-192.png",
];

const pageKey = (url) => url.origin + url.pathname;

// With obfuscation on, the server fills this with its random CSS/JS paths, replacing the ones in
// PRECACHE_ASSETS. Older cached CSS/JS is dropped on activate.
const UI_ASSETS = null;
// With obfuscation on, the server swaps the marker for { name: [seeded path, ...] }: Shadow's pages
// at their seeded paths, precached too. Unobfuscated it stays a String (see tabs.js).
const SEEDED_PAGES = Object("__shadow_pages__");

// Without this header the server answers shell pages with its decoy.
const REAL_PAGE = { "X-Requested-With": "XMLHttpRequest" };

// Origin-local page pass only. Storage errors must never stall cookie users.
function pagePassStore() {
  return new Promise(function (resolve) {
    var timer = setTimeout(fail, 1500), finished = false;
    function finish(result) { finished = true; clearTimeout(timer); resolve(result || ""); }
    function fail() { finish(""); }
    try {
      var open = indexedDB.open("shadow-page-pass", 1);
      open.onupgradeneeded = function () { open.result.createObjectStore("passes"); };
      open.onerror = open.onblocked = fail;
      open.onsuccess = function () {
        var db = open.result;
        try {
          if (finished) return;
          var tx = db.transaction("passes", "readonly");
          var store = tx.objectStore("passes");
          var op = store.get("current");
          tx.onabort = fail;
          tx.oncomplete = function () { finish(op.result); };
        } catch (e) { fail(); } finally { db.close(); }
      };
    } catch (e) { fail(); }
  });
}

const shellPages = new Set([...PRECACHE_PAGES, "/index.html",
  ...(SEEDED_PAGES instanceof String ? [] : Object.values(SEEDED_PAGES).map(([path]) => path))]);

function pageHeaders(token) {
  return token ? { ...REAL_PAGE, "X-Shadow-Pass": token } : REAL_PAGE;
}

async function precache() {
  if (DEV) return;
  const pages = await caches.open(PAGE_CACHE);
  const assets = await caches.open(STATIC_CACHE);
  const token = await pagePassStore();
  const add = async (cache, path, key) => {
    try {
      const protectedPage = cache === pages && new URL(path, self.location.origin).origin === self.location.origin;
      const res = await fetch(path, { credentials: "same-origin", headers: pageHeaders(protectedPage && token),
        redirect: protectedPage && token ? "error" : "follow" });
      if (res.ok && res.type === "basic") await cache.put(key, res);
    } catch {}
  };
  await Promise.all([
    ...[...PRECACHE_PAGES, ...(SEEDED_PAGES instanceof String ? [] : Object.values(SEEDED_PAGES).map(([path]) => path))]
      .map((path) => add(pages, path, self.location.origin + path)),
    ...(UI_ASSETS ? [...UI_ASSETS, ...PRECACHE_ASSETS.filter((path) => !/\.(?:css|m?js)$/.test(path))] : PRECACHE_ASSETS)
      .map((path) => add(assets, path, path)),
  ]);
}

/** Navigations to Shadow's own pages: network first, cached copy when offline. */
async function pageRequest(request, url) {
  const cache = await caches.open(PAGE_CACHE);
  // A top-level navigation gets the decoy first (src/server/decoy.html); its own script swaps to the real
  // page after the person interacts, so whatever reads the page as it loads — filter extensions included —
  // sees only the study page, on every visit. Sub-resource page fetches and the precache ask for the real
  // page directly. "manual" keeps redirects legal for a navigation.
  const real = request.destination !== "document";
  try {
    const token = real && url.origin === self.location.origin && shellPages.has(url.pathname) ? await pagePassStore() : "";
    const res = await fetch(url.href, { credentials: "same-origin", headers: real ? pageHeaders(token) : {}, redirect: "manual" });
    if (res.ok && res.type === "basic") cache.put(pageKey(url), res.clone());
    return res;
  } catch (e) {
    const cached = await cache.match(pageKey(url));
    if (cached) return cached;
    throw e;
  }
}

self.addEventListener("install", (event) => {
  toStomp("install", event);
  self.skipWaiting();
  event.waitUntil(precache());
});

self.addEventListener("activate", (event) => {
  toStomp("activate", event); // claims clients, keeps or drops its rewrite cache
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => (k.startsWith("shadow-static-") && k !== STATIC_CACHE) || (k.startsWith("shadow-pages-") && k !== PAGE_CACHE)).map((k) => caches.delete(k)));
      if (UI_ASSETS) {
        const current = new Set(UI_ASSETS);
        const assets = await caches.open(STATIC_CACHE);
        for (const request of await assets.keys()) {
          const { pathname } = new URL(request.url);
          if (/\.(?:css|m?js)$/.test(pathname) && !current.has(pathname)) await assets.delete(request);
        }
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  const { reason, data } = event.data ?? {};
  if (reason === "save-open-tabs") {
    event.waitUntil?.(self.history.setOpen(data));
  }
});

// ---------------------------------------------------------------- rewritten-script cache
// The browser's HTTP cache never sees proxied responses (they come from this worker), so every
// session re-fetched each script, stylesheet, font and image through the proxy, and scripts paid
// Scramjet's rewrite on the shell's thread again (about a second for a few MB of JS). Responses the
// site lets browsers cache (max-age / immutable, no cookies involved) are kept here, after the
// rewrite, until they expire. Keyed by the real URL: proxied URLs carry per-session ids.
const REWRITE_CACHE_VERSION = 2; // 2: entries carry x-shadow-size for the byte budget
// Largest response kept, per kind of request.
const REWRITE_LIMITS = { script: 12e6, style: 4e6, worker: 12e6, sharedworker: 12e6, font: 4e6, image: 2e6 };
// Bytes kept in all. Past this, expired entries and then the oldest go, down to 80% of it: an entry
// count alone let a few sites' scripts and images fill hundreds of MB.
const REWRITE_MAX_BYTES = 15e6;
const REWRITE_MAX_AGE = 7 * 24 * 3600;
let rewriteSetup = null;
let rewriteBytes = null; // the cache's size, known once the worker has trimmed it
let rewriteTrim = null;

function rewriteCacheSetup() {
  rewriteSetup ??= fetch("/v1/api/config", { cache: "no-store" })
    .then((r) => r.json())
    .catch(() => ({}))
    .then(({ prefix = "/~/s/", codecKey = "" }) => ({
      prefix,
      // The rewrite embeds this deploy's names, so a new seed or Shadow version gets a new cache.
      name: `shadow-rewrite-v${REWRITE_CACHE_VERSION}-${STATIC_CACHE}-${prefix.replace(/\W/g, "")}-${codecKey}`,
    }))
    .then(async (setup) => {
      for (const name of await caches.keys()) if (name.startsWith("shadow-rewrite-") && name !== setup.name) caches.delete(name);
      return setup;
    });
  return rewriteSetup;
}

/** The cache key for a proxied URL: its encoded real URL (and query), without the session ids. */
function rewriteKey(url, prefix) {
  if (!url.pathname.startsWith(prefix)) return null;
  const rest = url.pathname.slice(prefix.length).split("/").slice(2).join("/");
  return rest ? "https://shadow-rewrite.invalid/" + rest + url.search : null;
}

/** Seconds the site allows this response to be cached, or 0. */
function cacheLifetime(response) {
  if (response.status !== 200 || response.headers.has("set-cookie")) return 0;
  const vary = (response.headers.get("vary") || "").toLowerCase();
  if (/\*|cookie|authorization/.test(vary)) return 0;
  const cc = (response.headers.get("cache-control") || "").toLowerCase();
  if (/no-store|no-cache/.test(cc)) return 0;
  const maxAge = Number(/(?:^|,)\s*max-age=(\d+)/.exec(cc)?.[1] ?? 0);
  const age = Number(response.headers.get("age") || 0);
  const life = (/immutable/.test(cc) ? Math.max(maxAge, REWRITE_MAX_AGE) : maxAge) - age;
  return life >= 300 ? Math.min(life, REWRITE_MAX_AGE) : 0;
}

/** Drops expired entries, and when the cache is over REWRITE_MAX_BYTES the oldest (keys() lists oldest first). Returns the bytes left. */
async function trimRewriteCache(cache) {
  const entries = await Promise.all((await cache.keys()).map(async (key) => [key, (await cache.match(key))?.headers]));
  const size = (headers) => Number(headers?.get("x-shadow-size") || 0);
  let total = entries.reduce((sum, [, headers]) => sum + size(headers), 0);
  const trimTo = total > REWRITE_MAX_BYTES ? REWRITE_MAX_BYTES * 0.8 : Infinity;
  const now = Date.now();
  for (const [key, headers] of entries) {
    if (Number(headers?.get("x-shadow-expires")) > now && total <= trimTo) continue;
    total -= size(headers);
    await cache.delete(key);
  }
  return total;
}

async function proxiedRequest(event) {
  const request = event.request;
  // Not request.cache "reload": frames Shadow opens get it on every subresource, not just hard reloads.
  const maxBytes = REWRITE_LIMITS[request.destination];
  if (DEV || request.method !== "GET" || !maxBytes || request.cache === "no-store" || request.headers.has("range"))
    return $scramjetController.route(event);
  let setup, key;
  try {
    setup = await rewriteCacheSetup();
    key = rewriteKey(new URL(request.url), setup.prefix);
  } catch {}
  if (!key) return $scramjetController.route(event);

  const cache = await caches.open(setup.name);
  const hit = await cache.match(key);
  if (hit && Number(hit.headers.get("x-shadow-expires")) > Date.now()) return hit;

  const response = await $scramjetController.route(event);
  const life = cacheLifetime(response);
  const length = Number(response.headers.get("content-length") || 0);
  if (life && length <= maxBytes) {
    const copy = response.clone();
    event.waitUntil(
      (async () => {
        const body = await copy.arrayBuffer();
        if (body.byteLength > maxBytes) return;
        const headers = new Headers(copy.headers);
        headers.set("x-shadow-expires", String(Date.now() + life * 1000));
        headers.set("x-shadow-size", String(body.byteLength));
        await cache.put(key, new Response(body, { status: 200, statusText: copy.statusText, headers }));
        if (rewriteBytes !== null) rewriteBytes += body.byteLength;
        if (rewriteBytes === null || rewriteBytes > REWRITE_MAX_BYTES) {
          rewriteTrim ??= trimRewriteCache(cache).then((total) => (rewriteBytes = total)).finally(() => (rewriteTrim = null));
          await rewriteTrim;
        }
      })().catch(() => {}),
    );
  }
  return response;
}

// ---------------------------------------------------------------- proxy error page
// A proxied page that fails to load (the site is down, the connection to Shadow's server dropped, the
// tab's proxy is gone) used to show the browser's own "might be temporarily down" page. Frames get
// this instead: what went wrong in plain words, the error itself behind a toggle, Try again, and a
// button that copies the details (plus the shell's own debug log) for a bug report. Called from the
// Scramjet controller's fetch handler (runtime-patches.mjs); anything but a page load gets the
// network error it always did.
const ERROR_KINDS = [
  [/proxy for this tab stopped/i, "This tab's proxy stopped", "Shadow was reloaded or closed in another window while this page was open. Reloading the page starts it again."],
  [/dns|resolv|lookup|ENOTFOUND|not known|no such host/i, "Couldn't find {host}", "The address may be misspelled, or the site may no longer exist."],
  [/timed? ?out|timeout/i, "{host} took too long to respond", "The site may be overloaded or down. Try again in a moment."],
  [/certificate|tls|ssl|handshake/i, "Couldn't make a secure connection to {host}", "The site's security certificate couldn't be verified."],
  [/refused|unreachable|private address|EHOSTUNREACH|ECONNREFUSED/i, "{host} refused to connect", "The site may be down, or it may not accept connections through a proxy."],
  [/websocket|wisp|transport|socket/i, "Lost the connection to Shadow's server", "Your connection to Shadow dropped. Try again; if it keeps happening, your network may be blocking it."],
  // What Wisp reports for most failures (unknown host, refused, closed early): it doesn't say which.
  [/./, "Couldn't reach {host}", "The site may be down, the address may be wrong, or it may not allow proxies. Check the address and try again."],
];

function proxyErrorPage(request, error) {
  if (request.mode !== "navigate") return undefined;
  const message = String(error?.message ?? error ?? "Unknown error").replace(/^Error: /, "");
  // The site's address is encoded in the URL; the page reads it from the shell below.
  const page = { host: "this site" };
  const [, title, hint] = ERROR_KINDS.find(([test]) => test.test(message));
  const debug = {
    error: message,
    // The stack is the worker's RPC plumbing unless the error started in the worker itself.
    stack: error?.stack && !/\.recieve \(/.test(error.stack) ? String(error.stack).split("\n").slice(0, 8).join("\n") : undefined,
    request: { url: request.url, destination: request.destination, method: request.method },
    worker: STATIC_CACHE,
    time: new Date().toISOString(),
  };
  const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const json = JSON.stringify(debug).replace(/</g, "\\u003c");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title.replace("{host}", "this site"))}</title>
<style>
:root{--bg:#080c17;--text:#e0f2fe;--accent:#3b82f6;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:var(--bg);color:var(--text);font:15px/1.55 Poppins,system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;min-height:100vh;padding:32px 20px}
main{width:min(560px,100%);animation:in .32s cubic-bezier(.16,1,.3,1) both}
@keyframes in{from{opacity:0;transform:translateY(8px)}}
[data-icon]{width:44px;height:44px;border-radius:12px;display:grid;place-items:center;background:color-mix(in srgb,var(--accent) 16%,transparent);color:var(--accent);margin-bottom:18px}
h1{font-size:22px;line-height:1.3;margin:0 0 8px;font-weight:600;letter-spacing:-.01em;overflow-wrap:anywhere}
p{margin:0 0 22px;color:color-mix(in srgb,var(--text) 62%,transparent)}
[data-row]{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:22px}
button{font:inherit;font-size:14px;font-weight:500;border-radius:10px;padding:9px 16px;cursor:pointer;border:1px solid color-mix(in srgb,var(--text) 14%,transparent);background:color-mix(in srgb,var(--text) 5%,transparent);color:var(--text);transition:background .15s}
button:hover{background:color-mix(in srgb,var(--text) 10%,transparent)}
button[data-primary]{background:var(--accent);border-color:transparent;color:#fff}
button[data-primary]:hover{background:color-mix(in srgb,var(--accent) 85%,#fff)}
details{border:1px solid color-mix(in srgb,var(--text) 10%,transparent);border-radius:12px;background:color-mix(in srgb,var(--text) 3%,transparent)}
summary{cursor:pointer;padding:11px 14px;font-size:13.5px;color:color-mix(in srgb,var(--text) 70%,transparent);user-select:none;list-style:none;display:flex;align-items:center;gap:8px}
summary::-webkit-details-marker{display:none}
summary::before{content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);transition:transform .15s}
details[open] summary::before{transform:rotate(45deg)}
pre{margin:0;padding:0 14px 14px;font:12.5px/1.6 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;color:color-mix(in srgb,var(--text) 80%,transparent);max-height:280px;overflow:auto}
</style></head><body><main>
<div data-icon aria-hidden="true"><svg width="24" height="24" viewBox="0 -960 960 960" fill="currentColor"><path d="M480-280q17 0 28.5-11.5T520-320q0-17-11.5-28.5T480-360q-17 0-28.5 11.5T440-320q0 17 11.5 28.5T480-280Zm-40-160h80v-240h-80v240Zm40 360q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z"/></svg></div>
<h1>${esc(title.replace("{host}", page.host))}</h1>
<p>${esc(hint)}</p>
<div data-row><button data-retry data-primary type="button">Try again</button><button data-copy type="button">Copy debug info</button></div>
<details><summary>Error details</summary><pre></pre></details>
</main><script>
(() => {
  const debug = ${json};
  const title = ${JSON.stringify(title).replace(/</g, "\\u003c")};
  let shell;
  try { shell = top.document; } catch {}
  // The real address, theme colours and the shell's own error log, when Shadow is the top window.
  try {
    const decoded = top.tabs?.currentUrl?.(top.tabs.tabsArr[top.tabs.activeTabIndex]);
    if (decoded && /^https?:/.test(decoded) && top.tabs.tabsArr[top.tabs.activeTabIndex]?.iframe?.contentWindow === window) {
      debug.page = decoded;
      const host = new URL(decoded).host;
      document.querySelector("h1").textContent = title.replace("{host}", host);
      document.title = title.replace("{host}", host);
    }
  } catch {}
  try {
    const css = getComputedStyle(shell.documentElement);
    const set = (name, value) => value && document.documentElement.style.setProperty(name, value.trim());
    set("--accent", css.getPropertyValue("--accent"));
    set("--text", css.getPropertyValue("--text"));
    set("--bg", css.getPropertyValue("--secondary") || css.getPropertyValue("--primary"));
  } catch {}
  debug.browser = navigator.userAgent;
  debug.online = navigator.onLine;
  const lines = [
    "Shadow proxy error",
    "Page: " + (debug.page || "(unknown)"),
    "Error: " + debug.error,
    ...(debug.stack && debug.stack !== debug.error ? ["Stack: " + debug.stack.replace(/\\n/g, "\\n  ")] : []),
    "Request: " + debug.request.method + " " + debug.request.destination + " " + debug.request.url,
    "Online: " + debug.online,
    "Worker: " + debug.worker,
    "Time: " + debug.time,
    "Browser: " + debug.browser,
  ];
  document.querySelector("pre").textContent = lines.slice(1).join("\\n");
  document.querySelector("[data-retry]").onclick = () => location.reload();
  const copy = document.querySelector("[data-copy]");
  copy.onclick = async () => {
    let text = lines.join("\\n");
    try { if (top.dewasper) text += "\\n\\n" + top.dewasper.dump(20); } catch {}
    let done = false;
    for (const clip of [navigator.clipboard, (() => { try { return top.navigator.clipboard; } catch {} })()]) {
      if (done || !clip) continue;
      try { await clip.writeText(text); done = true; } catch {}
    }
    if (!done) {
      const area = document.createElement("textarea");
      area.value = text; area.style.cssText = "position:fixed;opacity:0";
      document.body.append(area); area.select();
      try { done = document.execCommand("copy"); } catch {}
      area.remove();
    }
    copy.textContent = done ? "Copied" : "Couldn't copy";
    setTimeout(() => (copy.textContent = "Copy debug info"), 1800);
  };
})();
</script></body></html>`;
  return new Response(html, {
    status: 502,
    statusText: "Proxy Error",
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-shadow-error": "1" },
  });
}
self.proxyErrorPage = proxyErrorPage;

const FAVICON_CACHE = "shadow-favicons-v1";
async function faviconRequest(event) {
  const cache = await caches.open(FAVICON_CACHE);
  const hit = await cache.match(event.request);
  const refresh = () =>
    fetch(event.request).then((response) => {
      if (response.ok) cache.put(event.request, response.clone()).catch(() => {});
      return response;
    });
  if (hit) {
    const age = Date.now() - new Date(hit.headers.get("date") || 0).getTime();
    if (age > 7 * 86_400_000) event.waitUntil(refresh().catch(() => {}));
    return hit;
  }
  return refresh();
}

// Games load their files from these hosts, which refuse some of them and are blocked on some networks:
// Shadow's server fetches them instead (src/server/shelf.mjs, cdnRoute; the same list is there).
const GAME_HOSTS = ["cdn.jsdelivr.net", "rawcdn.githack.com", "raw.githack.com", "bbcdn.githack.com", "raw.githubusercontent.com", "cdn.statically.io", "unpkg.com", "cdnjs.cloudflare.com", "code.jquery.com", "ajax.googleapis.com"];
async function gameFile(request, url) {
  const range = request.headers.get("range");
  try {
    const res = await fetch("/books/cdn/" + url.host + url.pathname + url.search, { method: request.method, headers: range ? { range } : {}, signal: request.signal });
    if (res.ok || res.status === 404 || res.status === 416) return res;
  } catch {}
  return fetch(request); // the server couldn't: straight from the CDN
}

self.addEventListener("fetch", (event) => {
  if (isStompRequest(new URL(event.request.url))) return toStomp("fetch", event);
  if ($sapphireRouter.shouldRoute(event)) {
    event.respondWith($sapphireRouter.route(event));
    return;
  }
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith(proxiedRequest(event));
    return;
  }
  // Shadow's own static assets: serve from cache, refresh in the background.
  let url;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }
  if (GAME_HOSTS.includes(url.host) && /^(GET|HEAD)$/.test(event.request.method) && event.request.mode !== "navigate") {
    event.respondWith(gameFile(event.request, url));
    return;
  }
  // Site icons for the tab strip, new tab and history: cache first, refreshed after a week.
  if (url.origin === self.location.origin && url.pathname === "/v1/api/favicon" && event.request.method === "GET") {
    event.respondWith(faviconRequest(event));
    return;
  }
  // Account-gated content must reach the server on every visit, including offline reloads.
  if (url.origin === self.location.origin &&
      (/^\/(?:pages\/)?(?:ai|roblox)\.html$/i.test(url.pathname) || /^\/in(?:\/|$)/i.test(url.pathname))) return;
  if (isCacheableStatic(url, event.request)) {
    event.respondWith(staleWhileRevalidate(event.request));
    return;
  }
  if (
    event.request.mode === "navigate" &&
    event.request.method === "GET" &&
    url.origin === self.location.origin &&
    !NO_CACHE.test(url.pathname)
  ) {
    event.respondWith(pageRequest(event.request, url));
  }
  // Everything else (APIs, the proxy runtime) goes to the network untouched.
});
