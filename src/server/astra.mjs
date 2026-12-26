// Cloud games from Astra, served from Shadow's own domains.
//
// Astra's partner setup puts their whole site (player page, scripts, API, signaling WebSocket) under
// one path on the partner's domain and sends X-Forwarded-Prefix so their pages build every URL under
// it. Here that path is a seeded word per domain (obfuscation.mjs: cloudPath), "/astra" only when
// obfuscation is off. Their client derives the prefix from the first path segment, so nothing else
// needs rewriting. Only signaling and the API pass through Shadow: the game itself is WebRTC between
// the player and Astra's machine (STUN, or Astra's own per-session TURN).
//
//   POST /v1/api/play/queue  { g } -> { t, ahead, wait, ready }   a place in line (src/server/cloud-queue.mjs)
//   GET  /v1/api/play/queue?t=…  -> { ahead, wait, ready }     where that place is now
//   POST /v1/api/play/queue/leave { t }                        gave up waiting (logged)
//   POST /v1/api/play        { g, t } -> { u }   the player URL, with a one-session token (t at the front)
//   GET  /v1/api/play/demand?days=7   admins only: the demand summary
//   GET  /v1/api/play/list   the catalog, raw deflate (like /books/data), logos under this domain's path
//   <path>/...               Astra, reverse-proxied: HTTP over a keep-alive pool, WebSocket as a raw pipe
//
// The secret key never leaves the server. Astra's cookies are renamed "a.<name>" and scoped to the
// path, and only those go upstream: Shadow's own cookies never reach Astra. Their hashed /assets/ and
// /cg/ images are kept in memory (they're immutable / week-long upstream), warmed at startup.
//
// Environment:
//   ASTRA_SECRET_KEY (or SHADOW_ASTRA_KEY)  the astra_sk_… key; without one this is off
//   SHADOW_ASTRA=off                        off even with a key
//   SHADOW_ASTRA_URL                        upstream (https://astra-education.top)
//   SHADOW_ASTRA_CACHE_MB                   memory for cached assets, per process (128)
//   SHADOW_ASTRA_PER_MIN                    sessions a client may start per minute (6)
import https from "node:https";
import tls from "node:tls";
import { createHash, createHmac } from "node:crypto";
import { brotliDecompressSync, deflateRawSync, gunzipSync, inflateSync } from "node:zlib";
import express from "express";
import { clientKey, createLimiter } from "./ratelimit.js";
import { createDemandLog, createQueue, summarize } from "./cloud-queue.mjs";

/** First path segments Astra's client treats as its own routes: never usable as the prefix. */
export const ASTRA_ROUTES = new Set(["", "browser", "chrome", "dashboard", "disclaimer", "dmca", "embed", "games", "lite", "login", "privacy", "sdk", "start", "terms", "troubleshoot", "q8fz2r7lp3v9"]);
// Mobile (Android) titles: Shadow lists PC games only.
const ANDROID = new Set(["quaternary", "tertiary"]);
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade", "host", "http2-settings"]);
// Upstream headers that would apply to Shadow's domain, or name Astra's CDN.
const DROP = new Set(["strict-transport-security", "alt-svc", "nel", "report-to", "server", "cf-ray", "cf-cache-status", "set-cookie", "content-length", "server-timing"]);
const COOKIE = "a.";
const EMBED_ID = /^as\d{4}$/;
const CATALOG_TTL = 30 * 60_000;

/** "name=v; Path=/; Domain=x; …" -> "a.name=v; Path=<base>/; …" (no Domain: host-only). */
export function scopeCookie(header, base) {
  const [pair, ...attrs] = String(header).split(";");
  const eq = pair.indexOf("=");
  if (eq < 1) return null;
  const kept = attrs.map((a) => a.trim()).filter((a) => a && !/^(path|domain)=/i.test(a));
  return [`${COOKIE}${pair.slice(0, eq).trim()}=${pair.slice(eq + 1).trim()}`, `Path=${base}/`, ...kept].join("; ");
}

/** The request's Cookie header with only Astra's cookies, un-renamed. Undefined when there are none. */
export function upstreamCookies(header) {
  if (!header) return undefined;
  const out = [];
  for (const part of String(header).split(";")) {
    const p = part.trim();
    if (p.startsWith(COOKIE) && p.indexOf("=") > COOKIE.length) out.push(p.slice(COOKIE.length));
  }
  return out.length ? out.join("; ") : undefined;
}

/** An upstream Location header, mapped under the base path. */
export function mapLocation(value, base, upstream) {
  try {
    const u = new URL(value, upstream);
    if (u.origin !== upstream.origin) return value;
    return base + u.pathname + u.search + u.hash;
  } catch {
    return value;
  }
}

/** Catalog entries Shadow lists: no mobile (Android) titles, logos as paths relative to the base. */
export function catalogFrom(data) {
  const games = Array.isArray(data?.games) ? data.games : [];
  const out = [];
  for (const g of games) {
    if (!g || !EMBED_ID.test(g.embedId) || ANDROID.has(g.provider) || typeof g.gameName !== "string") continue;
    out.push({ id: g.embedId, n: g.gameName.slice(0, 120), i: typeof g.logo === "string" && g.logo.startsWith("/") && !g.logo.startsWith("//") ? g.logo : "" });
  }
  return out;
}

/** Byte-bounded LRU of complete upstream responses. */
function lru(maxBytes) {
  const map = new Map();
  let bytes = 0;
  return {
    get(key) {
      const v = map.get(key);
      if (!v) return undefined;
      map.delete(key);
      map.set(key, v);
      return v;
    },
    set(key, value) {
      if (value.body.length > maxBytes / 8) return;
      const old = map.get(key);
      if (old) { bytes -= old.body.length; map.delete(key); }
      map.set(key, value);
      bytes += value.body.length;
      for (const [k, v] of map) {
        if (bytes <= maxBytes) break;
        map.delete(k);
        bytes -= v.body.length;
      }
    },
  };
}

// Only these are cached: hashed bundles (immutable) and catalog art (a week upstream).
const cacheable = (path) => /^\/assets\/[\w.-]+\.(?:js|css|woff2?|png|jpe?g|webp|svg|mp4)$/.test(path) || /^\/cg\/[\w.-]+\.(?:jpe?g|png|webp)$/.test(path);
// One cache entry per encoding the browser can take, not per Accept-Encoding string.
const encodingOf = (accept = "") => (/\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : "identity");
const decodeBody = (body, encoding = "") =>
  encoding === "br" ? brotliDecompressSync(body) : encoding === "gzip" ? gunzipSync(body) : encoding === "deflate" ? inflateSync(body) : body;
/** `html` with window.__ASTRA_PREFIX__ set to `base` (a seeded lowercase path, safe to inline) first in <head>. */
export const withAstraPrefix = (html, base) => html.replace(/<head\b[^>]*>/i, (m) => `${m}<script>window.__ASTRA_PREFIX__=${JSON.stringify(base)}</script>`);

export function createAstra({
  key = process.env.ASTRA_SECRET_KEY || process.env.SHADOW_ASTRA_KEY,
  upstream = process.env.SHADOW_ASTRA_URL || "https://astra-education.top",
  pathFor = () => "/astra",
  perMinute = Number(process.env.SHADOW_ASTRA_PER_MIN) || 6,
  cacheMb = Number(process.env.SHADOW_ASTRA_CACHE_MB) || 128,
  ipOf = (req) => req.ip,
  warm = true,
  /** Skips the line (the "cloudPriority" perk). */
  priority = async () => false,
  isAdmin = async () => false,
  queue: queueOptions = {},
  worker = 0,
  demand,
} = {}) {
  const enabled = !!key && process.env.SHADOW_ASTRA !== "off";
  // Read even when Astra is off here, so the dashboard still shows the demand it logged before.
  demand ??= createDemandLog({ worker });
  const up = new URL(upstream);
  const agent = new https.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 64, scheduling: "lifo", servername: up.hostname });
  const cache = lru(cacheMb * 1024 * 1024);
  const starts = createLimiter(perMinute);
  // An opaque, stable id per client for Astra's own per-player limits; not reversible without the key.
  const studentRef = (req) => createHmac("sha256", String(key)).update(clientKey(ipOf(req))).digest("hex").slice(0, 24);
  // The same id, shorter, for the line and the demand log: counts clients without naming them.
  const clientRef = (req) => studentRef(req).slice(0, 16);
  const queue = createQueue({ secret: String(key), ...queueOptions });
  const isPriority = (req) => Promise.resolve(priority(req)).catch(() => false);
  const forwarded = (req, base) => ({
    "x-forwarded-host": req.headers.host ?? "",
    "x-forwarded-proto": req.protocol ?? "https",
    "x-forwarded-prefix": base,
  });

  /** One upstream request, response streamed. */
  function request(method, path, headers, body) {
    return new Promise((resolve, reject) => {
      const r = https.request({ agent, host: up.hostname, port: up.port || 443, servername: up.hostname, method, path, headers: { ...headers, host: up.host } }, resolve);
      r.setTimeout(60_000, () => r.destroy(new Error("upstream timeout")));
      r.on("error", reject);
      if (body && typeof body.pipe === "function") body.pipe(r);
      else r.end(body);
    });
  }
  const collect = (stream) => new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
  async function json(method, path, headers, body) {
    const res = await request(method, path, { accept: "application/json", "accept-encoding": "identity", ...headers }, body);
    const text = (await collect(res)).toString();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: res.statusCode, data };
  }

  // ---- Catalog: fetched once per CATALOG_TTL, served stale if a refresh fails.
  let catalog = { games: null, at: 0, etag: "", packed: new Map() };
  let refreshing = null;
  function refresh() {
    refreshing ??= json("GET", "/api/cg/embed/games", {})
      .then(({ status, data }) => {
        if (status !== 200) throw new Error(`catalog ${status}`);
        const games = catalogFrom(data);
        if (!games.length) throw new Error("catalog empty");
        const etag = `W/"${createHash("sha256").update(JSON.stringify(games)).digest("hex").slice(0, 24)}"`;
        catalog = { games, at: Date.now(), etag, packed: new Map() };
      })
      .catch((e) => console.warn("[astra] catalog:", e.message))
      .finally(() => (refreshing = null));
    return refreshing;
  }
  async function listFor(base) {
    if (!catalog.games) await refresh();
    else if (Date.now() - catalog.at > CATALOG_TTL) refresh();
    if (!catalog.games) return null;
    let packed = catalog.packed.get(base);
    if (!packed) {
      packed = deflateRawSync(JSON.stringify({ games: catalog.games.map((g) => ({ id: g.id, n: g.n, i: g.i && base + g.i })) }));
      if (catalog.packed.size > 64) catalog.packed.clear();
      catalog.packed.set(base, packed);
    }
    return packed;
  }

  // ---- Warm the cache with the player's own bundles, so the first player doesn't wait on Astra.
  async function warmup() {
    try {
      const base = pathFor("");
      const page = await request("GET", "/embed/astra/as4452", { "accept-encoding": "identity", ...forwarded({ headers: { host: "localhost" } }, base) });
      const html = (await collect(page)).toString();
      const urls = new Set([...html.matchAll(/["'](?:\/[a-z0-9]+)?(\/assets\/[\w.-]+\.(?:js|css))["']/g)].map((m) => m[1]));
      const main = [...urls].find((u) => /\/index-[\w-]+\.js$/.test(u));
      if (main) {
        const res = await request("GET", main, { "accept-encoding": "identity" });
        const js = (await collect(res)).toString();
        // The chunks the embed player imports later.
        for (const m of js.matchAll(/\/assets\/((?:EmbedStreamPage|GamesStreamPage|EmbedShell|embedProxies|host)-[\w-]+\.js)/g)) urls.add("/assets/" + m[1]);
      }
      await Promise.all([...urls].map((u) => fill(u, "br").catch(() => {})));
    } catch (e) {
      console.warn("[astra] warmup:", e.message);
    }
  }
  async function fill(path, encoding) {
    const k = encoding + " " + path;
    if (cache.get(k)) return;
    const res = await request("GET", path, { "accept-encoding": encoding });
    const body = await collect(res);
    if (res.statusCode === 200) cache.set(k, { status: 200, headers: keepHeaders(res.headers), body });
  }
  function keepHeaders(headers) {
    const out = {};
    for (const [k, v] of Object.entries(headers)) if (!HOP.has(k) && !DROP.has(k)) out[k] = v;
    return out;
  }

  // ---- HTTP proxy
  async function proxy(req, res, base) {
    const path = req.originalUrl.slice(base.length) || "/";
    const pathname = path.split("?")[0];
    const encoding = encodingOf(req.headers["accept-encoding"]);
    if (req.method === "POST" && pathname === "/api/cg/stop") demand.log("stop", { c: clientRef(req) });
    const useCache = (req.method === "GET" || req.method === "HEAD") && cacheable(pathname) && !path.includes("?");
    if (useCache) {
      const hit = cache.get(encoding + " " + pathname);
      if (hit) {
        res.status(hit.status).set(hit.headers).set("content-length", String(hit.body.length));
        return req.method === "HEAD" ? res.end() : res.end(hit.body);
      }
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && k !== "cookie" && !k.startsWith("x-forwarded-") && k !== "x-real-ip" && v !== undefined) headers[k] = v;
    headers["accept-encoding"] = encoding;
    const cookies = upstreamCookies(req.headers.cookie);
    if (cookies) headers.cookie = cookies;
    Object.assign(headers, forwarded(req, base));
    if (headers.referer) headers.referer = headers.referer.replace(new RegExp(`^(https?://[^/]+)${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=/|$)`), "$1");

    let upRes;
    try {
      upRes = await request(req.method, path, headers, req.method === "GET" || req.method === "HEAD" ? undefined : req);
    } catch {
      if (!res.headersSent) res.status(502).end();
      return;
    }
    res.status(upRes.statusCode);
    const out = keepHeaders(upRes.headers);
    if (out.location) out.location = mapLocation(out.location, base, up);
    res.set(out);
    const setCookie = upRes.headers["set-cookie"];
    if (setCookie?.length) res.set("set-cookie", setCookie.map((c) => scopeCookie(c, base)).filter(Boolean));
    // Passed on compressed exactly as Astra sent it; compression() leaves an encoded response alone.
    // Astra's pages prefix their tags but not the lazy-loaded chunks and some API calls, which read
    // window.__ASTRA_PREFIX__ and fall back to the site root (404 here). Set it before their scripts run.
    if (req.method === "GET" && upRes.statusCode === 200 && /^text\/html/i.test(upRes.headers["content-type"] ?? "")) {
      const html = decodeBody(await collect(upRes), upRes.headers["content-encoding"]).toString("utf8");
      res.removeHeader("content-encoding");
      res.removeHeader("content-length");
      res.removeHeader("etag");
      return res.end(withAstraPrefix(html, base)); // compression() packs it again
    }
    if (upRes.headers["content-length"] && !upRes.headers["content-encoding"]) res.set("content-length", upRes.headers["content-length"]);
    if (req.method === "HEAD") { upRes.resume(); return res.end(); }
    if (useCache && upRes.statusCode === 200) {
      const chunks = [];
      let size = 0;
      upRes.on("data", (c) => { size += c.length; if (size < 8 * 1024 * 1024) chunks.push(c); });
      upRes.on("end", () => { if (size < 8 * 1024 * 1024) cache.set(encoding + " " + pathname, { status: 200, headers: out, body: Buffer.concat(chunks) }); });
    }
    res.on("close", () => upRes.destroy());
    upRes.pipe(res);
  }

  // ---- Session start: the key is used here and nowhere else.
  async function start(req, res, base) {
    res.set("Cache-Control", "private, no-store");
    if (req.get("sec-fetch-site") && req.get("sec-fetch-site") !== "same-origin") return res.sendStatus(403);
    const g = typeof req.body?.g === "string" ? req.body.g.toLowerCase() : "";
    if (!EMBED_ID.test(g)) return res.status(400).json({ error: "Unknown game." });
    if (catalog.games && !catalog.games.some((x) => x.id === g)) return res.status(404).json({ error: "That game isn't available." });
    const c = clientRef(req);
    const prio = await isPriority(req);
    const place = queue.redeem(req.body?.t, g, c);
    if (!prio && queue.enabled && !place) return res.status(409).json({ error: "Your place in line expired.", requeue: true });
    const who = clientKey(ipOf(req));
    if (!starts.take(who)) return res.status(429).json({ error: "Too many games started; try again in a minute." });
    const logStart = (ok, status) => demand.log("start", { c, g, ok, status, prio, waited: place ? Date.now() - place.at : undefined });
    let r;
    try {
      r = await json("POST", "/api/v1/assignments", {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        ...forwarded(req, base),
      }, JSON.stringify({ lesson: g, studentRef: studentRef(req) }));
    } catch (e) {
      // Didn't start: doesn't count against the per-minute limit.
      starts.give(who);
      console.warn("[astra] start: couldn't reach Astra:", e.message);
      logStart(false, 0);
      return res.status(502).json({ error: "Couldn't reach the game server." });
    }
    const d = r.data;
    if (r.status !== 200 || !d?.ok || typeof d.enrollmentToken !== "string" || !EMBED_ID.test(d.lesson?.id ?? "")) {
      starts.give(who);
      // Astra's own answer, so a failed start says why in the server log.
      console.warn(`[astra] start ${g} failed: ${r.status}${r.status === 401 || r.status === 403 ? " (key rejected)" : ""}`, JSON.stringify(d ?? null).slice(0, 300), "host:", req.headers.host);
      const status = r.status === 429 ? 429 : r.status === 404 ? 404 : 502;
      logStart(false, r.status);
      return res.status(status).json({ error: status === 429 ? "The game servers are busy; try again soon." : status === 404 ? "That game isn't available." : "Couldn't start the game." });
    }
    logStart(true, 200);
    // Astra retired /embed/sdk/ (it now redirects to their SDK page); the player is /embed/<partner>/<game>.
    res.json({ u: `${base}/embed/astra/${d.lesson.id}?st=${encodeURIComponent(d.enrollmentToken)}`, n: typeof d.lesson.title === "string" ? d.lesson.title : undefined });
  }

  // ---- The line
  const sameOrigin = (req) => !req.get("sec-fetch-site") || req.get("sec-fetch-site") === "same-origin";
  const place = (s) => ({ ahead: s.ahead, wait: Math.ceil(s.left / 1000), ready: s.ready });
  async function join(req, res) {
    res.set("Cache-Control", "private, no-store");
    if (!sameOrigin(req)) return res.sendStatus(403);
    const g = typeof req.body?.g === "string" ? req.body.g.toLowerCase() : "";
    if (!EMBED_ID.test(g)) return res.status(400).json({ error: "Unknown game." });
    if (catalog.games && !catalog.games.some((x) => x.id === g)) return res.status(404).json({ error: "That game isn't available." });
    const c = clientRef(req);
    const prio = await isPriority(req);
    const j = queue.join(g, c, prio);
    demand.log("join", { c, g, prio, ahead: j.n, crowd: j.crowd, again: req.body?.again === true || undefined });
    res.json({ t: j.t, ...place(j), prio: prio || undefined });
  }
  function status(req, res) {
    res.set("Cache-Control", "private, no-store");
    if (!sameOrigin(req)) return res.sendStatus(403);
    const s = queue.status(req.query.t, clientRef(req));
    if (!s) return res.status(410).json({ error: "Your place in line expired.", requeue: true });
    res.json(place(s));
  }
  // Sent as a beacon when the page closes before the game starts.
  function leave(req, res) {
    let body = req.body;
    if (typeof body === "string") try { body = JSON.parse(body); } catch { body = null; }
    const c = clientRef(req);
    const s = queue.status(body?.t, c);
    if (s && !body?.started) demand.log("leave", { c, g: s.g, ahead: s.ahead, waited: Date.now() - s.at });
    res.sendStatus(204);
  }

  const router = express.Router();
  router.post("/", express.json({ limit: "2kb" }), (req, res) => start(req, res, pathFor(req.hostname)));
  router.post("/queue", express.json({ limit: "1kb" }), join);
  router.get("/queue", status);
  router.post("/queue/leave", express.text({ type: "*/*", limit: "2kb" }), leave);
  router.get("/demand", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (!sameOrigin(req) || !(await Promise.resolve(isAdmin(req)).catch(() => false))) return res.sendStatus(404);
    const days = Math.min(Math.max(Math.floor(Number(req.query.days)) || 7, 1), 90);
    res.json(summarize(await demand.read(days + 1)));
  });
  router.get("/list", async (req, res) => {
    const base = pathFor(req.hostname);
    const packed = await listFor(base);
    if (!packed) return res.status(503).set("Retry-After", "30").end();
    res.set("Cache-Control", "public, max-age=0, must-revalidate, no-transform").set("ETag", catalog.etag).vary("Host");
    if (req.get("if-none-match") === catalog.etag) return res.status(304).end();
    res.type("application/octet-stream").send(packed);
  });

  /** Mounted early: everything under this host's base path. */
  function middleware(req, res, next) {
    const base = pathFor(req.hostname);
    if (req.path !== base && !req.path.startsWith(base + "/")) return next();
    if (req.path === base) return res.redirect(301, base + "/");
    proxy(req, res, base).catch(next);
  }

  // ---- WebSocket (signaling): a byte pipe to Astra after one rewritten request head.
  const WS_HEADERS = ["upgrade", "connection", "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-extensions", "origin", "user-agent", "pragma", "cache-control", "accept-language"];
  const wsOpen = new Map();
  const WS_PER_IP = 16;
  /** Handles the upgrade and returns true when the URL is under this host's base path. */
  function upgrade(req, socket, head, host) {
    const base = pathFor(host);
    if (!req.url.startsWith(base + "/")) return false;
    const ip = clientKey(ipOf(req));
    const c = clientRef(req);
    const from = Date.now();
    const open = wsOpen.get(ip) ?? 0;
    if (open >= WS_PER_IP) { socket.destroy(); return true; }
    wsOpen.set(ip, open + 1);
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      // A signaling socket's life is close enough to a play session's for the demand numbers.
      if (Date.now() - from > 5000) demand.log("session", { c, from });
      const left = (wsOpen.get(ip) ?? 1) - 1;
      if (left > 0) wsOpen.set(ip, left);
      else wsOpen.delete(ip);
    };
    const lines = [`GET ${req.url.slice(base.length)} HTTP/1.1`, `Host: ${up.host}`];
    for (const name of WS_HEADERS) {
      const v = req.headers[name];
      if (v !== undefined) lines.push(`${name}: ${v}`);
    }
    const cookies = upstreamCookies(req.headers.cookie);
    if (cookies) lines.push(`cookie: ${cookies}`);
    for (const [k, v] of Object.entries({ "x-forwarded-host": req.headers.host ?? "", "x-forwarded-proto": "https", "x-forwarded-prefix": base })) lines.push(`${k}: ${v}`);
    const upstreamSocket = tls.connect({ host: up.hostname, port: Number(up.port) || 443, servername: up.hostname, ALPNProtocols: ["http/1.1"] });
    const kill = () => { done(); socket.destroy(); upstreamSocket.destroy(); };
    socket.setNoDelay(true);
    socket.on("error", kill).on("close", kill);
    upstreamSocket.on("error", kill).on("close", kill);
    upstreamSocket.setTimeout(15_000, () => kill());
    upstreamSocket.once("secureConnect", () => {
      upstreamSocket.setNoDelay(true);
      upstreamSocket.write(lines.join("\r\n") + "\r\n\r\n");
      if (head?.length) upstreamSocket.write(head);
      // Astra's 101 head, cleaned like an HTTP response, then bytes both ways untouched.
      let buf = Buffer.alloc(0);
      const onHead = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) { if (buf.length > 16384) kill(); return; }
        upstreamSocket.off("data", onHead);
        upstreamSocket.setTimeout(0);
        const [status, ...rest] = buf.subarray(0, end).toString("latin1").split("\r\n");
        const kept = rest.filter((l) => {
          const name = l.slice(0, l.indexOf(":")).trim().toLowerCase();
          return !DROP.has(name) || name === "content-length";
        });
        for (const l of rest) if (/^set-cookie:/i.test(l)) {
          const scoped = scopeCookie(l.slice(l.indexOf(":") + 1).trim(), base);
          if (scoped) kept.push(`Set-Cookie: ${scoped}`);
        }
        socket.write([status, ...kept].join("\r\n") + "\r\n\r\n");
        const tail = buf.subarray(end + 4);
        if (tail.length) socket.write(tail);
        upstreamSocket.pipe(socket);
        socket.pipe(upstreamSocket);
      };
      upstreamSocket.on("data", onHead);
    });
    return true;
  }

  /** Fetches the catalog and fills the cache. Call once the base path can be computed. */
  function begin() {
    if (!enabled || !warm) return;
    refresh();
    warmup();
  }
  /** The demand summary for the admin dashboard (the same as GET /v1/api/play/demand). */
  const demandSummary = async (days = 7) => summarize(await demand.read(days + 1));
  return { enabled, router, middleware, upgrade, begin, queue, demand, demandSummary, _cache: cache };
}
