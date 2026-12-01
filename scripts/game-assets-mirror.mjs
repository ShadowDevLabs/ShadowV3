#!/usr/bin/env node
// Temporary game-assets mirror: moves /books/files off the old server without waiting for a 200 GB copy.
//
// Caddy serves /books/files/* straight from GAMES_DIR when the file is already there (fast path) and
// sends everything else here (see scripts/game-assets/Caddyfile.snippet). For a miss this service:
//   - streams the file from the old server to the visitor and, at the same time, into GAMES_DIR
//     (written to a temp file, renamed into place only when complete, so a half file is never served);
//   - keeps downloading to disk even if the visitor leaves early.
// In the background it slowly pulls files nobody asked for yet: the games catalog
// (public/books/learningcourses.json) first, then whatever those pages, scripts and stylesheets
// reference, then anything a directory listing on the old server shows. The crawl backs off while
// visitors are causing misses, and resumes after a restart (GAMES_DIR/.mirror/).
//
// No dependencies (Node 20+). Environment:
//   GAMES_UPSTREAM      https://phantom.lol/books/files/   base URL of the files on the old server
//   GAMES_UPSTREAM_IP   104.x.x.x   connect to this address instead of DNS (Host/SNI stay as in the URL)
//   GAMES_DIR           /var/www/game-assets
//   GAMES_PORT          8090   (listens on 127.0.0.1 only)
//   GAMES_CRAWL         2      background downloads at once (0 turns the crawl off)
//   GAMES_CRAWL_KBPS    0      cap per background download in KB/s (0 = no cap)
//   GAMES_DEMAND        48     visitor-driven downloads at once
//   GAMES_CATALOG       <repo>/public/books/learningcourses.json
//   GAMES_CATALOG_BASE  k12learning/   where the catalog's relative URLs live under GAMES_UPSTREAM
//
// Status (from the server itself): curl -s 127.0.0.1:8090/__mirror/status
import http from "node:http";
import https from "node:https";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import { dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Transform } from "node:stream";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const UPSTREAM = new URL(env.GAMES_UPSTREAM || "https://phantom.lol/books/files/");
if (!UPSTREAM.pathname.endsWith("/")) UPSTREAM.pathname += "/";
const UPSTREAM_IP = env.GAMES_UPSTREAM_IP || "";
const DIR = resolve(env.GAMES_DIR || "/var/www/game-assets");
const STATE = join(DIR, ".mirror");
const PORT = Number(env.GAMES_PORT) || 8090;
const CRAWL = env.GAMES_CRAWL === undefined ? 2 : Number(env.GAMES_CRAWL);
const CRAWL_KBPS = Number(env.GAMES_CRAWL_KBPS) || 0;
const DEMAND = Number(env.GAMES_DEMAND) || 48;
const CATALOG = env.GAMES_CATALOG || resolve(here, "../public/books/learningcourses.json");
const CATALOG_BASE = env.GAMES_CATALOG_BASE ?? "k12learning/";
const TIMEOUT = 30_000;
const PARSE_MAX = 8 * 1024 * 1024; // only look for references in text files up to this size
const MIME = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".xml": "application/xml", ".txt": "text/plain",
};
const TEXT = new Set([".html", ".htm", ".js", ".mjs", ".css", ".json", ".xml", ".txt", ""]);

const agent = new (UPSTREAM.protocol === "https:" ? https : http).Agent({
  keepAlive: true,
  maxSockets: DEMAND + Math.max(CRAWL, 1) + 4,
  // Talk to the old box by IP while keeping its hostname for Host and TLS.
  lookup: UPSTREAM_IP ? (_host, opts, cb) => (opts?.all ? cb(null, [{ address: UPSTREAM_IP, family: UPSTREAM_IP.includes(":") ? 6 : 4 }]) : cb(null, UPSTREAM_IP, UPSTREAM_IP.includes(":") ? 6 : 4)) : undefined,
});

// ---------------------------------------------------------------- paths

/** "/foo/bar.js" (relative to the mirror root) or null if it tries to leave it. */
function cleanPath(raw) {
  let p;
  try {
    p = decodeURIComponent(String(raw).split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (p.includes("\0") || p.includes("\\")) return null;
  p = posix.normalize("/" + p);
  if (p.startsWith("/..") || p.split("/").some((s) => s === ".." || s.startsWith(".mirror"))) return null;
  return p;
}
const diskPath = (p) => join(DIR, p.endsWith("/") ? p + "index.html" : p);
const upstreamUrl = (p) => new URL(p.slice(1).split("/").map(encodeURIComponent).join("/"), UPSTREAM);
const exists = (file) => fs.stat(file).then((s) => s.isFile(), () => false);

// ---------------------------------------------------------------- upstream

function get(p, headers = {}) {
  return new Promise((ok, fail) => {
    const url = upstreamUrl(p);
    const req = (url.protocol === "https:" ? https : http).get(url, { agent, headers: { "user-agent": "shadow-game-mirror", ...headers }, timeout: TIMEOUT }, ok);
    req.on("timeout", () => req.destroy(new Error("upstream timeout")));
    req.on("error", fail);
  });
}

const throttle = (kbps) =>
  new Transform({
    transform(chunk, _enc, done) {
      setTimeout(() => done(null, chunk), (chunk.length / (kbps * 1024)) * 1000);
    },
  });

const inflight = new Map(); // path -> Promise<boolean>: a download to disk already running
const missing = new Map(); // path -> time upstream said 404 (not asked again for 10 minutes)
const stats = { served: 0, saved: 0, bytes: 0, failed: 0, startedAt: Date.now() };

/**
 * Downloads `p` into the mirror. `res` (optional) gets the same bytes live. Resolves true when the
 * file is on disk. Text files get scanned for more files to fetch.
 */
async function fetchToDisk(p, { res = null, crawl = false } = {}) {
  const target = diskPath(p);
  const up = await get(p);
  if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location) {
    up.resume();
    // Directory without a trailing slash, or a moved file: follow it within the mirror.
    const next = new URL(up.headers.location, upstreamUrl(p));
    const rel = next.href.startsWith(UPSTREAM.href) ? "/" + next.href.slice(UPSTREAM.href.length) : null;
    if (res && rel) {
      res.writeHead(up.statusCode, { location: "/books/files" + rel });
      res.end();
    } else if (res) res.writeHead(502).end();
    if (rel) enqueue(cleanPath(rel), true);
    return false;
  }
  if (up.statusCode !== 200) {
    up.resume();
    if (up.statusCode === 404) missing.set(p, Date.now());
    if (res && !res.headersSent) res.writeHead(up.statusCode === 404 ? 404 : 502).end();
    return false;
  }
  const length = Number(up.headers["content-length"]) || 0;
  if (res) {
    res.writeHead(200, {
      "content-type": up.headers["content-type"] || MIME[extname(target).toLowerCase()] || "application/octet-stream",
      ...(length ? { "content-length": length } : {}),
      "cache-control": "public, max-age=3600",
    });
  }
  await fs.mkdir(dirname(target), { recursive: true, mode: 0o755 });
  const tmp = join(STATE, "tmp", randomBytes(8).toString("hex"));
  const file = createWriteStream(tmp, { mode: 0o644 });
  let received = 0;
  const parse = TEXT.has(extname(target).toLowerCase()) && (!length || length <= PARSE_MAX) ? [] : null;
  let parsedBytes = 0;
  const source = crawl && CRAWL_KBPS ? up.pipe(throttle(CRAWL_KBPS)) : up;
  return new Promise((ok) => {
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      stats.failed++;
      console.warn(`[mirror] ${p}: ${err?.message ?? err}`);
      file.destroy();
      fs.rm(tmp, { force: true }).catch(() => {});
      if (res && !res.writableEnded) res.destroy();
      ok(false);
    };
    source.on("data", (chunk) => {
      received += chunk.length;
      if (parse && (parsedBytes += chunk.length) <= PARSE_MAX) parse.push(chunk);
      // The visitor may leave early; the file keeps downloading for the next one.
      if (res && !res.destroyed) res.write(chunk);
      if (!file.write(chunk)) {
        source.pause();
        file.once("drain", () => source.resume());
      }
    });
    source.on("error", fail);
    up.on("aborted", () => fail(new Error("upstream aborted")));
    source.on("end", () => {
      if (res && !res.destroyed) res.end();
      if (length && received !== length) return fail(new Error(`short read ${received}/${length}`));
      file.end(async () => {
        try {
          await fs.rename(tmp, target);
        } catch (e) {
          return fail(e);
        }
        stats.saved++;
        stats.bytes += received;
        if (parse) discover(p, Buffer.concat(parse).toString("utf8"));
        ok(true);
      });
    });
  });
}

/** One download per path at a time; later callers wait for it (crawl) or proxy their own copy (visitor). */
function ensure(p, opts) {
  if (inflight.has(p)) return inflight.get(p);
  const job = fetchToDisk(p, opts)
    .catch((e) => {
      stats.failed++;
      console.warn(`[mirror] ${p}: ${e?.message ?? e}`);
      if (opts?.res && !opts.res.headersSent) opts.res.writeHead(502).end();
      return false;
    })
    .finally(() => inflight.delete(p));
  inflight.set(p, job);
  return job;
}

// ---------------------------------------------------------------- serving misses

let demandActive = 0;
let lastDemand = 0;

const server = http.createServer(async (req, res) => {
  if (req.url === "/__mirror/status" && !req.headers["x-forwarded-for"]) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ...stats, demandActive, inflight: inflight.size, queued: queue.length, seen: seen.size, upstream: UPSTREAM.href, via: UPSTREAM_IP || "dns" }, null, 2));
  }
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
  const p = cleanPath(req.url);
  if (!p) return res.writeHead(400).end();
  const target = diskPath(p);
  // Landed between Caddy's check and now: serve it.
  if (await exists(target)) {
    stats.served++;
    res.writeHead(200, { "content-type": MIME[extname(target).toLowerCase()] || "application/octet-stream" });
    return req.method === "HEAD" ? res.end() : createReadStream(target).pipe(res);
  }
  if (Date.now() - (missing.get(p) ?? 0) < 600_000) return res.writeHead(404).end();
  lastDemand = Date.now();
  // Ranges, HEAD, a download already running, or too busy: pass through without saving, and queue
  // the whole file for the crawl.
  if (req.method === "HEAD" || req.headers.range || inflight.has(p) || demandActive >= DEMAND) {
    enqueue(p, true);
    try {
      const up = await get(p, req.headers.range ? { range: req.headers.range } : {});
      const pass = Object.fromEntries(["content-type", "content-length", "content-range", "accept-ranges", "location"].filter((h) => up.headers[h]).map((h) => [h, up.headers[h]]));
      if (pass.location) pass.location = pass.location.replace(UPSTREAM.href, "/books/files/");
      res.writeHead(up.statusCode, pass);
      if (req.method === "HEAD") return up.resume(), res.end();
      up.pipe(res);
      req.on("close", () => up.destroy());
    } catch {
      if (!res.headersSent) res.writeHead(502).end();
    }
    return;
  }
  demandActive++;
  seen.add(p);
  try {
    await ensure(p, { res });
  } finally {
    demandActive--;
  }
});

// ---------------------------------------------------------------- background crawl

const queue = []; // paths to fetch, most wanted first
const seen = new Set(); // every path ever queued (or fetched), so nothing is queued twice

function enqueue(p, front = false) {
  if (!p || seen.has(p)) return;
  seen.add(p);
  front ? queue.unshift(p) : queue.push(p);
}

/** Pulls file references out of a downloaded page, script, stylesheet, manifest or directory listing. */
function discover(p, text) {
  const base = upstreamUrl(p);
  const found = new Set();
  const patterns = [
    /(?:src|href|data-src|poster|data)\s*=\s*["']([^"'#]+)["']/gi, // HTML attributes (and autoindex links)
    /url\(\s*["']?([^"')]+)["']?\s*\)/gi, // CSS
    /(?:import|from)\s*\(?\s*["']([^"']+)["']/g, // JS modules
    // Quoted relative paths with a file extension: Unity loaders, game data lists, asset manifests.
    /["'`]((?:\.{0,2}\/)?[\w@%+~-][\w@%+~.-]*(?:\/[\w@%+~.-]+)*\.(?:js|mjs|json|wasm|data|unityweb|br|gz|png|jpe?g|gif|webp|svg|mp3|ogg|wav|m4a|mp4|webm|woff2?|ttf|otf|css|html?|xml|txt|bin|pck|swf|atlas|fnt|glb|gltf|bundle|mem|symbols|framework|loader))["'`]/gi,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) found.add(m[1].trim());
  // Scripts and manifests usually name files relative to the page that loads them, not to
  // themselves (a Unity loader in Build/ asks for "Build/game.data"), so also try the parent folders.
  const ext = extname(p).toLowerCase();
  const bases = [base];
  if (ext === ".js" || ext === ".mjs" || ext === ".json") bases.push(new URL("../", base), new URL("../../", base));
  for (const ref of found) {
    if (/^(data|blob|javascript|mailto):/i.test(ref) || ref.startsWith("?")) continue;
    for (const from of ref.startsWith("/") || /^[a-z]+:/i.test(ref) ? [base] : bases) {
      let url;
      try {
        url = new URL(ref, from);
      } catch {
        continue;
      }
      if (url.origin !== UPSTREAM.origin || !url.pathname.startsWith(UPSTREAM.pathname)) continue;
      enqueue(cleanPath("/" + url.pathname.slice(UPSTREAM.pathname.length)));
    }
  }
}

async function crawlWorker(n) {
  for (;;) {
    // Visitors first: while misses are coming in, only one background download runs.
    const busy = Date.now() - lastDemand < 3000 || demandActive > 0;
    if (!queue.length || (busy && n > 0)) {
      await new Promise((r) => setTimeout(r, busy ? 1500 : 5000));
      continue;
    }
    const p = queue.shift();
    try {
      const target = diskPath(p);
      if (await exists(target)) {
        // Already here (a restart, or a visitor got it): still scan it if it's text we haven't.
        if (TEXT.has(extname(target).toLowerCase()) && !scanned.has(p)) {
          const st = await fs.stat(target);
          if (st.size <= PARSE_MAX) discover(p, await fs.readFile(target, "utf8"));
        }
      } else if (Date.now() - (missing.get(p) ?? 0) >= 600_000) {
        await ensure(p, { crawl: true });
      }
      scanned.add(p);
    } catch (e) {
      console.warn(`[mirror] crawl ${p}: ${e?.message ?? e}`);
    }
  }
}
const scanned = new Set();

// ---------------------------------------------------------------- state across restarts

async function loadState() {
  await fs.mkdir(join(STATE, "tmp"), { recursive: true, mode: 0o755 });
  // Temp files left by a crash are incomplete by definition.
  for (const name of await fs.readdir(join(STATE, "tmp"))) await fs.rm(join(STATE, "tmp", name), { force: true });
  try {
    const saved = JSON.parse(await fs.readFile(join(STATE, "queue.json"), "utf8"));
    for (const p of saved.queue ?? []) enqueue(p);
    for (const p of saved.seen ?? []) seen.add(p);
    console.log(`[mirror] resumed: ${queue.length} queued, ${seen.size} known`);
  } catch {}
  // The catalog: every game's page and thumbnail, in catalog order (the front page first).
  try {
    const catalog = JSON.parse(await fs.readFile(CATALOG, "utf8"));
    for (const list of Object.values(catalog))
      for (const game of Array.isArray(list) ? list : [])
        for (const ref of [game.url, game.imageUrl]) if (typeof ref === "string") enqueue(cleanPath("/" + CATALOG_BASE + ref.replace(/^\/+/, "")));
  } catch (e) {
    console.warn(`[mirror] no catalog at ${CATALOG} (${e.message}); crawling from directory listings only`);
  }
  // Directory listings, if the old server has autoindex on, reveal everything else.
  enqueue("/");
  enqueue(cleanPath("/" + CATALOG_BASE));
}

async function saveState() {
  const tmp = join(STATE, "queue.json.tmp");
  await fs.writeFile(tmp, JSON.stringify({ queue, seen: [...seen] }));
  await fs.rename(tmp, join(STATE, "queue.json"));
}

await fs.mkdir(DIR, { recursive: true, mode: 0o755 });
await loadState();
setInterval(() => saveState().catch((e) => console.warn("[mirror] state save failed:", e.message)), 30_000).unref();
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => saveState().finally(() => process.exit(0)));
for (let i = 0; i < CRAWL; i++) crawlWorker(i);
setInterval(() => console.log(`[mirror] saved ${stats.saved} files (${(stats.bytes / 1e9).toFixed(2)} GB), ${queue.length} queued, ${demandActive} visitor downloads`), 300_000).unref();
server.listen(PORT, "127.0.0.1", () => console.log(`[mirror] ${UPSTREAM.href}${UPSTREAM_IP ? ` via ${UPSTREAM_IP}` : ""} -> ${DIR}, misses on 127.0.0.1:${PORT}, crawl x${CRAWL}`));
