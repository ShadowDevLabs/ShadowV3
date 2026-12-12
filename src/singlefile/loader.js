// Single-file build: the service worker that sits next to the .svg/.html (scripts/singlefile.mjs).
//
// It is registered from the folder it's uploaded to, so it works at the host's root or in any
// subfolder. Shadow's files live in Cache Storage, filled by the page from the single file. Every
// text file was built with a placeholder in place of the site root; this worker swaps it for the
// folder it runs in. Shadow's own service worker code runs inside this one: its handlers are kept
// here and called once the files are read, and its importScripts() reads from the cache.
//
// __SF_CONST__ is filled in by the build: { c: cache name, p: root placeholder, b: channel name,
// e: the single files' own names }.
const K = __SF_CONST__;
const P = K.p;
const D = new URL(".", location.href).pathname.slice(0, -1); // "" at the host's root
const A = self.addEventListener.bind(self);
const T = {};
self.addEventListener = (type, fn, options) =>
  /^(fetch|message|install|activate)$/.test(type) ? (T[type] ??= []).push(fn) : A(type, fn, options);

/** Cache key of a same-origin path inside this folder, or null. */
const key = (path) => (path === D ? P + "/" : path.startsWith(D + "/") ? P + path.slice(D.length) : null);
const tx = (text) => text.split(P).join(D);
const TEXT = /^text\/|javascript|json|xml|manifest/;
const done = new Map(); // key -> rebased text
const nativeFetch = self.fetch.bind(self);
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

let loading = null;
let loaded = null;
const ready = () =>
  (loading ??= (async () => {
    // The external build unpacks each pack into a cache of its own and points at it from K.c.
    const home = await caches.open(K.c);
    const current = await home.match(P + "/__cur");
    const c = current ? await caches.open(await current.text()) : home;
    const meta = await c.match(P + "/__sf");
    if (!meta) throw new Error("not unpacked");
    const m = JSON.parse(tx(await meta.text()));
    // The single file's own settings: an API server (the external build's pack server) if the pack has none.
    try {
      const own = await (await home.match(P + "/__wisp")).json();
      if (!m.a && own.a) m.a = own.a;
    } catch {}
    if (m.a && !m.g) m.g = m.a + "/books/files/";
    if (!self.__sfRan) {
      self.__sfRan = 1;
      // Shadow's worker fetches its own files (precache, config): those come from the cache too.
      self.fetch = async (input, init) => {
        try {
          const request = new Request(input, init);
          const url = new URL(request.url);
          const k = url.origin === location.origin ? key(decodeURIComponent(url.pathname)) : null;
          if (k != null && (request.method === "GET" || request.method === "HEAD")) {
            const own = await local(k, url, request, c, m, true);
            if (own) return own;
          }
        } catch {}
        return nativeFetch(input, init);
      };
      const files = {};
      await Promise.all(m.i.map(async (path) => (files[path] = tx(await (await c.match(P + path)).text()))));
      self.importScripts = (...urls) => {
        for (const u of urls) {
          const path = new URL(u, location.href).pathname;
          (0, eval)(files[path.startsWith(D + "/") ? path.slice(D.length) : path] ?? "");
        }
      };
      (0, eval)(tx(await (await c.match(P + m.s)).text()));
    }
    return (loaded = { c, m });
  })().catch((error) => {
    loading = null;
    throw error;
  }));
ready().catch(() => {});

/** Runs Shadow's handlers for an event. Returns what they answered with and waited on. */
function dispatch(type, event) {
  const waits = [];
  let answer;
  const proxy = new Proxy(event, {
    get(target, prop) {
      if (prop === "respondWith") return (value) => void (answer = value);
      if (prop === "waitUntil") return (value) => void waits.push(value);
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  for (const fn of T[type] ?? []) {
    try {
      fn.call(self, proxy);
    } catch (error) {
      console.error(error);
    }
  }
  return { answer, waits };
}

// --------------------------------------------------------------------------- the relay bridge
// The shell's relay connection fetches for this worker: site icons and search suggestions straight
// from their sources (what Shadow's server would do), and, with an API server set at build time,
// Shadow's other server routes (store, sync, game files) from that server. The host needs no
// backend, and the traffic looks like the rest of the relay traffic.
const channel = new BroadcastChannel(K.b);
const waiting = new Map();
channel.onmessage = (event) => {
  const reply = event.data;
  if (reply?.r && waiting.has(reply.r)) {
    waiting.get(reply.r)(reply);
    waiting.delete(reply.r);
  }
};
const NULL_BODY = new Set([101, 103, 204, 205, 304]);
async function bridge(request, target) {
  if (typeof request === "string") request = new Request(request);
  const shells = (await clients.matchAll({ type: "window" })).filter((client) => {
    const path = new URL(client.url).pathname;
    return path === D + "/" || path === D + "/index.html";
  });
  if (!shells.length) return new Response("", { status: 503 });
  const body = request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();
  const headers = [...request.headers].filter(([name]) => !/^(cookie|origin|referer|sec-|host$)/i.test(name));
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve(new Response("", { status: 504 }));
    }, 30000);
    waiting.set(id, (reply) => {
      clearTimeout(timer);
      if (reply.e) return resolve(new Response("", { status: 502 }));
      const out = new Headers();
      for (const [name, value] of reply.h) if (!/^(content-encoding|content-length|transfer-encoding|set-cookie)$/i.test(name)) out.append(name, value);
      resolve(new Response(NULL_BODY.has(reply.s) || request.method === "HEAD" ? null : reply.b, { status: reply.s, statusText: reply.t, headers: out }));
    });
    channel.postMessage({ q: id, u: target, m: request.method, h: headers, b: body });
  });
}

// --------------------------------------------------------------------------- Shadow's files

/** The script every page of the site gets first: the folder, the relay, the worker's address. */
async function headScript(c, m, shell) {
  let own = {};
  try {
    own = await (await (await caches.open(K.c)).match(P + "/__wisp")).json();
  } catch {}
  const config = {
    b: D,
    w: own.w || m.w[0] || "",
    l: [...new Set([...(own.l ?? []), ...m.w.map((u) => new URL(u).host)])],
    s: [D + m.s, D + "/sw.js"],
    r: location.href,
    k: K.b,
    a: shell,
  };
  return "<script>(" + m.h + ")(" + JSON.stringify(config).replace(/</g, "\\u003c") + ")</script>";
}

async function serve(hit, k, c, m, request) {
  const type = hit.headers.get("content-type") || "";
  if (!TEXT.test(type)) return request.method === "HEAD" ? new Response(null, { headers: hit.headers }) : hit;
  let text = done.get(k);
  if (text == null) {
    text = tx(await hit.text());
    if (!type.includes("html")) done.set(k, text);
  }
  if (type.includes("html")) {
    const shell = k === P + "/index.html";
    const head = await headScript(c, m, shell);
    const at = text.search(/<head[^>]*>/i);
    text = at < 0 ? head + text : text.replace(/<head[^>]*>/i, (tag) => tag + head);
  }
  return new Response(request.method === "HEAD" ? null : text, { headers: { "content-type": type } });
}

const SUGGEST = {
  duckduckgo: [(q) => `https://duckduckgo.com/ac/?q=${q}&type=list`, (b) => (Array.isArray(b?.[1]) ? b[1] : Array.isArray(b) ? b.map((r) => r?.phrase) : [])],
  google: [(q) => `https://suggestqueries.google.com/complete/search?client=firefox&q=${q}`, (b) => b?.[1] ?? []],
  yandex: [(q) => `https://suggest.yandex.com/suggest?part=${q}`, (b) => b?.[1] ?? []],
};
const ICON_HOST = /^[a-z0-9.-]{1,253}$/;

async function suggestions(request, url) {
  const [address, pick] = SUGGEST[request.headers.get("engine") || "google"] ?? [];
  const text = (url.searchParams.get("query") || "").trim().slice(0, 200);
  if (!address || !text) return json([]);
  try {
    const res = await bridge(address(encodeURIComponent(text)));
    return json(pick(await res.json()).filter((s) => typeof s === "string").slice(0, 10));
  } catch {
    return json([]);
  }
}

async function siteIcon(url) {
  const host = (url.searchParams.get("host") || "").toLowerCase().replace(/^www\./, "");
  const size = Number(url.searchParams.get("sz") || 32);
  if (!ICON_HOST.test(host) || ![16, 32, 64, 128].includes(size)) return new Response("", { status: 400 });
  const res = await bridge(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=${size}`);
  return res.ok ? new Response(await res.arrayBuffer(), { headers: { "content-type": res.headers.get("content-type") || "image/png" } }) : new Response("", { status: 404 });
}

/**
 * Answers a same-origin request for the site from the cache, or with what Shadow's server would
 * say. `inner`: asked by Shadow's own worker code (its icon cache sits in front of siteIcon()).
 */
async function local(k, url, request, c, m, inner = false) {
  if (k.startsWith(P + "/__")) return new Response("", { status: 404 });
  if (k === P + "/v1/api/favicon") return inner ? siteIcon(url) : null;
  if (k === P + "/v1/api/search-suggestions") return suggestions(request, url);
  const api = m.local[k.slice(P.length)];
  if (api !== undefined) {
    if (k === P + "/v1/api/version") return new Response(api, { headers: { "content-type": "text/plain" } });
    return json(api);
  }
  if (k.startsWith(P + "/v1/api/") || k === P + "/csrf-token") {
    if (m.a) return bridge(request, m.a + k.slice(P.length) + url.search);
    return json({ error: "unavailable" }, 404);
  }
  if (k.startsWith(P + "/books/files/")) {
    if (m.g) return bridge(request, m.g + k.slice((P + "/books/files/").length) + url.search);
    return new Response("", { status: 404 });
  }
  let hit = await c.match(k, { ignoreSearch: true });
  if (!hit && !k.endsWith("/") && (await c.match(k + "/index.html"))) {
    return Response.redirect(D + k.slice(P.length) + "/" + url.search, 301);
  }
  hit ??= await c.match(k.endsWith("/") ? k + "index.html" : k + ".html");
  return hit ? serve(hit, k.endsWith("/") ? k + "index.html" : k, c, m, request) : null;
}

A("install", (event) => event.waitUntil(ready().then(() => Promise.all(dispatch("install", event).waits))));
A("activate", (event) => event.waitUntil(ready().then(() => Promise.all(dispatch("activate", event).waits)).then(() => clients.claim())));
A("message", (event) => {
  if (event.data?.sf === "reset") {
    done.clear();
    return;
  }
  event.waitUntil(ready().then(() => Promise.all(dispatch("message", event).waits)));
});

A("fetch", (event) => {
  const request = event.request;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {}
  const k = url.origin === location.origin ? key(path) : null;
  // The single file and this worker always come from the host, so a new build can load.
  if (k != null && (K.e.includes(k.slice(P.length + 1)) || url.href === location.href)) return;
  if (k == null && loaded) {
    const { answer } = dispatch("fetch", event);
    if (answer) event.respondWith(answer);
    return;
  }
  event.respondWith(
    ready()
      .then(async ({ c, m }) => {
        if (k != null && (request.method === "GET" || request.method === "HEAD")) {
          const own = await local(k, url, request, c, m);
          if (own) return own;
        }
        const { answer } = dispatch("fetch", event);
        if (answer) return answer;
        // Posts to Shadow's server routes (sync, joins): only the API server can answer those.
        if (k != null && /^\/(v1\/api\/|csrf-token$)/.test(k.slice(P.length))) {
          return m.a ? bridge(request, m.a + k.slice(P.length) + url.search) : json({ error: "unavailable" }, 404);
        }
        return nativeFetch(request);
      })
      .catch(() => nativeFetch(request)),
  );
});
