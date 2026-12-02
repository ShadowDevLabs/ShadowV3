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

// Bump to invalidate the static cache when a change can't wait for the background refresh.
const STATIC_CACHE = "shadow-static-v3";
// Shadow's own HTML pages, kept for offline use (network first, see pageRequest()).
const PAGE_CACHE = "shadow-pages-v2";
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
      if (res && res.ok && res.type === "basic") cache.put(request, res.clone());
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
  "/pages/games.html",
  "/pages/history.html",
  "/pages/downloads.html",
  "/pages/settings.html",
];
const PRECACHE_ASSETS = [
  ...["index", "loading", "themes", "shell", "features", "main", "home", "books", "history", "history-page", "roblox", "settings"].map((n) => `/css/${n}.css`),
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

// The Roblox shell has different isolation headers. Keep its offline response separate.
const pageKey = (url) => {
  const isolated = url.pathname === "/" &&
    (url.searchParams.get("player") === "roblox" || url.searchParams.get("url") === "shadow://roblox");
  return url.origin + url.pathname + (isolated ? "?player=roblox" : "");
};

// With obfuscation on, the server fills this with its random CSS/JS paths, replacing the ones in
// PRECACHE_ASSETS. Older cached CSS/JS is dropped on activate.
const UI_ASSETS = null;

async function precache() {
  if (DEV) return;
  const pages = await caches.open(PAGE_CACHE);
  const assets = await caches.open(STATIC_CACHE);
  const add = async (cache, path, key) => {
    try {
      const res = await fetch(path, { credentials: "same-origin" });
      if (res.ok && res.type === "basic") await cache.put(key, res);
    } catch {}
  };
  await Promise.all([
    ...PRECACHE_PAGES.map((path) => add(pages, path, self.location.origin + path)),
    ...(UI_ASSETS ? [...UI_ASSETS, ...PRECACHE_ASSETS.filter((path) => !/\.(?:css|m?js)$/.test(path))] : PRECACHE_ASSETS)
      .map((path) => add(assets, path, path)),
  ]);
}

/** Navigations to Shadow's own pages: network first, cached copy when offline. */
async function pageRequest(request, url) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok && res.type === "basic") cache.put(pageKey(url), res.clone());
    return res;
  } catch (e) {
    const cached = await cache.match(pageKey(url));
    if (cached) return cached;
    throw e;
  }
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(precache());
});

self.addEventListener("activate", (event) => {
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
const REWRITE_CACHE_VERSION = 1;
// Largest response kept, per kind of request.
const REWRITE_LIMITS = { script: 12e6, style: 4e6, worker: 12e6, sharedworker: 12e6, font: 4e6, image: 2e6 };
const REWRITE_MAX_ENTRIES = 2500;
const REWRITE_MAX_AGE = 7 * 24 * 3600;
let rewriteSetup = null;
let rewritePuts = 0;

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
        await cache.put(key, new Response(body, { status: 200, statusText: copy.statusText, headers }));
        // Every 50 writes: over the limit, drop the oldest batch (keys() lists oldest first).
        if (++rewritePuts % 50) return;
        const keys = await cache.keys();
        if (keys.length > REWRITE_MAX_ENTRIES) await Promise.all(keys.slice(0, 250).map((k) => cache.delete(k)));
      })().catch(() => {}),
    );
  }
  return response;
}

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

self.addEventListener("fetch", (event) => {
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
  // Site icons for the tab strip, new tab and history: cache first, refreshed after a week.
  if (url.origin === self.location.origin && url.pathname === "/v1/api/favicon" && event.request.method === "GET") {
    event.respondWith(faviconRequest(event));
    return;
  }
  // Account-gated content must reach the server on every visit, including offline reloads.
  if (url.origin === self.location.origin &&
      (/^\/(?:pages\/)?(?:ai|roblox)\.html$/i.test(url.pathname) || /^\/(?:in|webclient)(?:\/|$)/i.test(url.pathname) ||
       url.searchParams.get("player") === "roblox" || url.searchParams.get("url") === "shadow://roblox")) return;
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
