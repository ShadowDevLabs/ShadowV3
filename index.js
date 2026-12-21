import express from "express";
import basicAuth from "express-basic-auth";
import { server as wisp } from "@mercuryworkshop/wisp-js/server";
import https from "https";
import http from "http";
import compression from "compression";
import cookieParser from "cookie-parser";
import * as cheerio from "cheerio";
import { doubleCsrf } from "csrf-csrf";
import { createServer } from "http";
import { WebSocketServer } from "ws";
import { randomBytes } from "node:crypto";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, join, resolve } from "path";
import { users, port, brokenSites } from "./config.js";
import { build, isBuilt } from "./scripts/build.mjs";
import { runtimeFiles } from "./src/server/runtime-files.mjs";
import { domainMatcher, installObfuscation } from "./src/server/obfuscation.mjs";
import { ops, opsInfo } from "./src/server/ops.mjs";
import { createAdLoader } from "./src/server/ad-loader.mjs";
import { createMetrics } from "./src/server/metrics.mjs";
import { syncRouter } from "./src/server/sync.js";
import { clientKey, rateLimit } from "./src/server/ratelimit.js";
import { loadSignupGuard } from "./src/server/accounts/signup-guard.mjs";
import { dusqRouter } from "./src/server/dusq.mjs";
import { faviconRoute } from "./src/server/favicons.mjs";
import { AI_MODELS, AI_TIERS, aiClient, aiKeyPool, aiLimiter, aiTierOf, checkAiMessages, hasFiles, hasImages, tierAllows } from "./src/server/ai.mjs";
import { patchRuntime, PATCHES as RUNTIME_PATCHES } from "./src/server/runtime-patches.mjs";
import { readFileSync, statSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { installDev } from "./src/server/dev.mjs";
import { createWebTransportRelay } from "./src/server/webtransport-relay.mjs";
// import { registerNativeJoin } from "./src/server/native-joins.mjs";
import { startH3Relay } from "./src/server/h3-relay.mjs";
// import { relayTickets } from "./src/server/relay-ticket.mjs";
import { storeListing, storeIcon } from "./src/server/webstore.mjs";
import { invidiousHealth, invidiousProxy, startInvidious } from "./src/server/invidious.mjs";
import { ASTRA_ROUTES, createAstra } from "./src/server/astra.mjs";
import { musicRouter } from "./src/server/music.mjs";
import { createRelayHosts } from "./src/server/relay-hosts.mjs";
import cluster from "node:cluster";
import { subresourceFallback } from "./src/server/subresource-fallback.mjs";
import { Readable } from "node:stream";

import dotenv from "dotenv";
import { setDefaultResultOrder } from "node:dns";
dotenv.config();

const require = createRequire(import.meta.url);
const version =
  process.env.npm_package_version ?? require("./package.json").version;
const publicPath = fileURLToPath(new URL("./public/", import.meta.url));

const { paths: runtimePaths, runtime } = runtimeFiles(publicPath);
const { scramjetPath, controllerPath, epoxyPath, libcurlPath, erudaPath } = runtimePaths;

if (!isBuilt()) {
  console.log("[build] public/dist is missing or out of date, building it now...");
  await build({ quiet: true });
}
const app = express();
// Watched user agents (Lightspeed's crawlers; see watchRequest): noted before anything else runs.
app.use((req, _res, next) => {
  try { watchRequest(req); } catch {}
  next();
});
const server = createServer(app);
app.disable("x-powered-by");
// req.ip comes from Caddy's X-Forwarded-For; other requests keep their socket address.
app.set("trust proxy", "loopback");
// gzip/brotli for text responses.
app.use(compression());
// Relay-only hosts (src/server/relay-hosts.mjs): their decoy blog, before anything Shadow serves.
const relayHosts = createRelayHosts();
app.use(relayHosts.middleware);
const accountService = process.env.SHADOW_ACCOUNT_ORIGIN
  ? (await import("./src/server/accounts/index.mjs")).accounts(process.env, fetch, fetch, await loadSignupGuard())
  : null;
// Older shells can still ask for access or submit a join after the player is paused.
app.all(["/v1/api/account/access/roblox", "/v1/api/native-join"], (_req, res) =>
  res.set("Cache-Control", "no-store").status(503).json({ error: "Roblox is coming soon." }),
);
// CDN (Bunny) mirror hostnames for account approval, posted with SHADOW_CDN_KEY.
if (accountService) app.use("/v1/api/cdn-hosts", accountService.cdnHosts);
if (accountService) app.use(accountService.middleware);
// app.get("/v1/api/account/access/roblox", async (req,res) => res.set("Cache-Control","no-store").sendStatus(!accountService || await accountService.allowed(req,"roblox") ? 204 : 403));
app.get("/v1/api/account/ads", (_req,res) => res.set("Cache-Control","no-store").json({ showAds:true }));
app.get("/v1/api/account/enabled", (_req,res) => res.set("Cache-Control","no-store").json({enabled:false}));
app.get("/v1/api/account/start", (_req,res) => res.status(503).type("text").send("Accounts are not configured on this mirror."));

// npm run dev (dev.js): no caching. Before every route, so its handlers win.
if (process.env.SHADOW_DEV === "1") installDev(app, publicPath);

/**
 * Small in-memory cache with a TTL and size cap, for upstream lookups many users share.
 */
function ttlCache(ttl, max) {
  const map = new Map();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return undefined;
      if (Date.now() - hit.at > ttl) {
        map.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, { at: Date.now(), value });
      // Map keeps insertion order, so the first key is the oldest entry.
      while (map.size > max) map.delete(map.keys().next().value);
    },
  };
}

/** fetch() that gives up instead of holding a request open on a slow upstream. */
function fetchWithTimeout(url, options = {}, ms = 5000) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(ms) });
}
// ads.txt for ad crawlers: the exact bytes of public/ads.txt, read on each request (an edit goes live
// without a restart). Before basic auth, which crawlers can't pass, and the obfuscation layer.
const adsTxtPath = join(publicPath, "ads.txt");
app.get("/ads.txt", (_req, res, next) => {
  res.set("Cache-Control", "public, max-age=3600").type("text/plain; charset=utf-8");
  res.sendFile(adsTxtPath, (err) => err && next());
});

// Caddy's on_demand TLS `ask`: certificates only for SHADOW_DOMAINS. Before basic auth, which Caddy doesn't send.
// Only registered when domains are listed.
if (process.env.SHADOW_DOMAINS) {
  const listedDomain = domainMatcher(process.env.SHADOW_DOMAINS);
  app.get("/v1/api/tls-ask", (req, res) => res.sendStatus(listedDomain(req.query.domain) ? 200 : 403));
}
if (Object.keys(users).length > 0)
  app.use(basicAuth({ users, challenge: true }));
// Invidious at /in/ on every domain (src/server/invidious.mjs). Started with Shadow; in cluster mode
// the first worker runs Docker and the rest use it.
const invidious = startInvidious({
  dataDir: join(dirname(fileURLToPath(import.meta.url)), "data"),
  manage: !cluster.isWorker || cluster.worker.id === 1,
});
if (invidious.enabled) app.use("/in", invidiousProxy(invidious));
app.get("/v1/api/invidious/health", invidious.enabled ? invidiousHealth(invidious) : (req, res) => res.json({ ok: false }));
// Astra cloud games (src/server/astra.mjs): their player under one seeded path per domain, sessions
// started here with the server's key. `obfuscation` is set further down, before any request arrives.
const astra = createAstra({
  pathFor: (host) => obfuscation?.cloudPath(host, ASTRA_ROUTES) ?? "/astra",
  ipOf: (req) => req.ip ?? upgradeIp(req),
  // The "cloudPriority" perk (Discord roles, set in the admin panel) and admins skip the line.
  priority: async (req) =>
    !!accountService && ((await accountService.allowed(req, "cloudPriority")) || (await accountService.isAdmin(req))),
  isAdmin: (req) => accountService?.isAdmin(req) ?? false,
  worker: cluster.worker?.id ?? 0,
});
if (astra.enabled) {
  app.use(astra.middleware);
  app.use("/v1/api/play", astra.router);
}

app.use((req, res, next) => {
  if (req.method === 'POST') {
    const len = parseInt(req.headers['content-length'], 10);
    if (req.path !== '/ask' && len > 102400) {
      return res.status(413).end();
    }
  }
  next();
});
// Roblox's web player (shadow://roblox → play.roblox.com) needs SharedArrayBuffer, so it gets a
// cross-origin-isolated window of its own. Ordinary Shadow windows keep their embed policy.
app.use((req, res, next) => {
  if (req.path === "/" && req.query.player === "roblox") {
    // res.set("Cross-Origin-Opener-Policy", "same-origin");
    // res.set("Cross-Origin-Embedder-Policy", "credentialless");
    return res.set("Cache-Control", "no-store").redirect("/?url=shadow%3A%2F%2Froblox");
  }
  next();
});
// Local engine probe (prototype/webclient), for development only: never streams the ~100 MB engine
// through the server. Players download it straight from Roblox's CDN (public/assets/js/direct-cdn.js).
/* Roblox engine probe, paused for this release.
if (process.env.SHADOW_WEBCLIENT_DIR) {
  const probeDir = fileURLToPath(new URL("./prototype/webclient/", import.meta.url));
  app.use("/webclient/", (req, res, next) => {
    res.set("Cross-Origin-Opener-Policy", "same-origin");
    res.set("Cross-Origin-Embedder-Policy", "credentialless");
    next();
  });
  app.get("/webclient/", (_req, res) => res.sendFile(join(probeDir, "index.html")));
  app.get("/webclient/boot.js", (_req, res) => res.sendFile(join(probeDir, "boot.js")));
  for (const name of ["WebClient.js", "WebClient.wasm", "WebClient.fsindex.txt"]) {
    app.get("/webclient/" + name, (_req, res) => res.sendFile(join(resolve(process.env.SHADOW_WEBCLIENT_DIR), name)));
  }
}
*/
// Proxy runtime, served from node_modules.
//   /scramjet/    rewriter + client
//   /controller/  page, injected and service worker scripts
//   /epoxy/, /libcurl/  wisp transports
//   /eruda/       devtools console
//   /dist/        our bundles (scripts/build.mjs)
// With obfuscation on these are served from seeded paths and never mounted here.
// The decoy and its page pass (proof of work + optional invisible CAPTCHA) come from shadow-ops
// (src/server/ops.mjs). Only with obfuscation on, since that's what serves the decoy.
if (ops) console.log(`[shadow-ops] decoy and page pass from shadow-ops ${opsInfo.commit}, installed ${opsInfo.installedAt}`);
else console.warn("[shadow-ops] not installed: pages are served without the decoy or page pass. Run npm run ops with shadow-ops next to this checkout.");
// Support codes (/v1/api/session/debug) open for Shadow administrators, or with SHADOW_PASS_ADMIN_KEY.
const pagePass = ops && process.env.SHADOW_OBFUSCATE !== "off" ? await ops.createPagePass({ isAdmin: (req) => accountService?.isAdmin(req) ?? false }) : null;
pagePass?.routes(app);
const obfuscation = installObfuscation(app, { publicPath, runtime, pass: pagePass });
// The ad network's loader from Shadow's own domain at a seeded path (src/server/ad-loader.mjs).
// SHADOW_AD_LOADER: the upstream script URL; "off" loads it from the network's domain as before.
// Needs obfuscation (that's where the seeded path comes from).
const adLoaderUpstream = process.env.SHADOW_AD_LOADER ?? "https://js.rev.iq/phantom.lol";
if (obfuscation && adLoaderUpstream !== "off") {
  const adLoader = createAdLoader({ upstream: adLoaderUpstream, cacheFile: join(dirname(fileURLToPath(import.meta.url)), "data", "ad-loader.json") });
  obfuscation.mountLib(adLoader.handle);
}
astra.begin();
if (!obfuscation) {
  const runtimeStatic = { maxAge: 3600000 }; // 1 hour: these change whenever the packages are bumped
  // Runtime files with speed fixes (src/server/runtime-patches.mjs), patched once here.
  for (const url of Object.keys(RUNTIME_PATCHES)) {
    const body = patchRuntime(url, readFileSync(runtime.get(url), "utf8"));
    app.get(url, (req, res) => res.set("Cache-Control", "public, max-age=3600").type("js").send(body));
  }
  app.use("/scramjet/", express.static(scramjetPath, runtimeStatic));
  app.use("/controller/", express.static(controllerPath, runtimeStatic));
  app.use("/epoxy/", express.static(epoxyPath, runtimeStatic));
  app.use("/libcurl/", express.static(libcurlPath, runtimeStatic));
  app.use("/eruda/", express.static(erudaPath, runtimeStatic));
  // Revalidated on every load so a redeploy takes effect immediately.
  app.use("/dist/", express.static(join(publicPath, "dist"), { maxAge: 0 }));
  app.get("/sw.js", (req, res) => {
    res.set("Cache-Control", "no-cache");
    res.sendFile(join(publicPath, "sw.js"));
  });
}
app.use("/privacy", express.static(publicPath + "/privacy.html"));
// The game list as raw deflate with no Content-Encoding: traffic shows bytes, not hundreds of game
// names. The page inflates it (DecompressionStream). Read once: a changed list needs a restart.
const gameList = deflateRawSync(readFileSync(join(publicPath, "books", "learningcourses.json")));
app.get("/books/data", (req, res) => {
  res.set("Cache-Control", "public, max-age=0, must-revalidate, no-transform").type("application/octet-stream").send(gameList); // no-transform: already compressed
});

// Shadow's own files. Images and fonts are cached for a week. Everything else is revalidated,
// because a long max-age would make the service worker's background refresh hide a deploy.
const shellStatic = express.static(publicPath, {
  maxAge: 604800000,
  setHeaders(res, filePath) {
    if (/\.(html?|js|mjs|css|json|webmanifest)$/i.test(filePath)) {
      res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
    }
  },
});
// public/dist/ is runtime too: with obfuscation on it only answers at its seeded paths.
app.use((req, res, next) => (obfuscation && req.path.startsWith("/dist/") ? next() : shellStatic(req, res, next)));
// Game assets this server doesn't have in public/books/files, from GAMES_UPSTREAM: by default
// phantom.lol over https (its http address redirects visitors there); during a move, the local
// game-assets mirror (scripts/game-assets/server-b.sh sets GAMES_UPSTREAM=http://127.0.0.1:8090/).
const gamesUpstream = new URL(process.env.GAMES_UPSTREAM || "https://phantom.lol/books/files/");
if (!gamesUpstream.pathname.endsWith("/")) gamesUpstream.pathname += "/";
const gamesClient = gamesUpstream.protocol === "http:" ? http : https;
const gamesAgent = new gamesClient.Agent({ keepAlive: true, maxSockets: 64 });
app.use("/books/files/", (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  const baseUrl = new URL(gamesUpstream);

  const mountPath = "/books/files/";
  const originalUrl = req.originalUrl || req.url || "";
  const suffix = originalUrl.startsWith(mountPath)
    ? originalUrl.slice(mountPath.length)
    : "";

  const [rawPath, rawQuery = ""] = suffix.split("?");

  if (rawPath.includes("..") || rawPath.includes("\\")) {
    res.status(400).end("Invalid path");
    return;
  }

  let safePath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  baseUrl.pathname = baseUrl.pathname.replace(/\/+$/, "") + safePath;
  baseUrl.search = rawQuery ? `?${rawQuery}` : "";
  // Checked after URL parsing, which also resolves encoded dots (%2e%2e) the check above can't see.
  if (!baseUrl.pathname.startsWith(gamesUpstream.pathname)) return res.status(400).end("Invalid path");

  const sourceUrl = baseUrl.toString();

  // Pass along what lets the upstream answer cheaply (ranges, 304s).
  const headers = {};
  for (const name of ["range", "if-none-match", "if-modified-since", "accept"]) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  if (process.env.GAMES_TOKEN) headers["x-games-token"] = process.env.GAMES_TOKEN;
  const upstream = gamesClient
    .get(sourceUrl, { headers, timeout: 20000, agent: gamesAgent, method: req.method }, (sourceResponse) => {
      // The mirror's own 404 page (Shadow's, if it runs Shadow) would name the site: answer with ours.
      if (sourceResponse.statusCode === 404) {
        sourceResponse.resume();
        return notFound(req, res);
      }
      const outHeaders = { ...sourceResponse.headers };
      delete outHeaders["set-cookie"]; // the mirror's cookies would land on this site
      // Game assets never change in place, so let browsers and CDNs cache them.
      if (sourceResponse.statusCode === 200 && !outHeaders["cache-control"]) {
        outHeaders["cache-control"] = "public, max-age=86400";
      }
      res.writeHead(sourceResponse.statusCode, outHeaders);
      sourceResponse.pipe(res);
      sourceResponse.on("error", () => res.destroy());
    })
    .on("timeout", () => upstream.destroy(new Error("upstream timed out")))
    .on("error", (err) => {
      if (res.headersSent) return res.destroy();
      res.statusCode = 502;
      res.end(`Error fetching file: ${err.message}`);
    });
  // The visitor left: stop downloading on their behalf.
  res.on("close", () => upstream.destroy());
});

// Tells the page whether this browser honours Document-Isolation-Policy (roblox.js, play()).
app.get("/v1/api/isolation-probe", (req, res) => {
  res.set("Document-Isolation-Policy", "isolate-and-credentialless");
  res.set("Cache-Control", "no-store");
  res.type("html").send("<!doctype html><script>parent.postMessage({ isolationProbe: true, isolated: self.crossOriginIsolated }, location.origin)</script>");
});

// Where the HTTP/3 (UDP) relay listens, for webtransport-shim.js; 404 when it isn't running.
// When Roblox is limited to a Discord role, members get a signed ticket to carry over UDP, where
// the relay can't read cookies (relay-ticket.mjs).
let h3Relay = null;
// const tickets = relayTickets({ dataDir: join(dirname(fileURLToPath(import.meta.url)), "data") });
app.get("/v1/api/relay-h3", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!h3Relay) return res.status(404).json({});
  res.json({ ...h3Relay.info(), restrictRoblox: true });
  /* Roblox relay tickets, paused for this release.
  const restrictRoblox = accountService ? !accountService.publicRoblox() : false;
  let ticket;
  if (restrictRoblox) {
    try {
      if (await accountService.allowed(req, "roblox")) ticket = tickets.issue();
    } catch {}
  }
  res.json({ ...h3Relay.info(), restrictRoblox, ticket, ticketTtl: ticket ? tickets.ttl : undefined });
  */
});

// A desktop join for the relay to find by server name (roblox-join.js; native-joins.mjs).
/* Roblox desktop join, paused for this release.
app.post("/v1/api/native-join", rateLimit(30), express.json({ limit: "80kb" }), (req, res) => {
  if (req.get("sec-fetch-site") && req.get("sec-fetch-site") !== "same-origin") return res.status(403).end();
  if (process.env.SHADOW_NATIVE_JOIN === "off") return res.status(404).end();
  const host = registerNativeJoin(req.body?.joinScript);
  res.status(host ? 204 : 400).end();
});
*/

// The site pack that single-file external builds download through a relay (scripts/singlefile.mjs
// --pack writes it). Read per request, so a rebuilt pack ships without a restart; an unchanged one
// answers 304 to the ETag the file sends.
const singlefilePack = join(dirname(fileURLToPath(import.meta.url)), "dist", "singlefile", "pack");
app.get(process.env.SHADOW_SINGLEFILE_PACK_PATH || "/v1/api/sf/pack", (req, res) => {
  let etag;
  try {
    statSync(join(singlefilePack, "pack.bin"));
    etag = readFileSync(join(singlefilePack, "pack.etag"), "utf8").trim();
  } catch {
    return res.sendStatus(404);
  }
  res.set({ "Cache-Control": "no-cache", ETag: etag, "Content-Type": "application/octet-stream" });
  if (req.get("If-None-Match") === etag) return res.sendStatus(304);
  res.sendFile(join(singlefilePack, "pack.bin"));
});

// User agents to watch for (SHADOW_WATCH_UA, a regex; default: Lightspeed's crawlers). A match is only
// logged and raised as an alert on the admin dashboard; the request is served as usual.
const watchUa = (() => {
  try { return new RegExp(process.env.SHADOW_WATCH_UA || "lightspeed|lssrocket", "i"); } catch { return /lightspeed|lssrocket/i; }
})();
function watchRequest(req, upgrade = false) {
  const ua = req.headers["user-agent"] ?? "";
  if (!watchUa.test(ua)) return;
  const ip = req.ip ?? upgradeIp(req);
  const path = (req.originalUrl ?? req.url ?? "").split("?")[0];
  if (metrics.sighting({ kind: /lssrocket/i.test(ua) ? "Lightspeed Rocket" : /lightspeed/i.test(ua) ? "Lightspeed" : "watched agent", host: req.headers.host, path: upgrade ? path + " (websocket)" : path, ua, ip, scope: presenceScope(ip) }))
    console.warn(`[watch] ${ua} from ${ip} on ${req.headers.host}${path}`);
}

// Traffic for the admin dashboard (src/server/metrics.mjs): open Shadow windows ping /v1/api/presence
// once a minute (public/assets/js/presence.js); open wisp connections are sampled alongside.
const metrics = await createMetrics({
  file: join(dirname(fileURLToPath(import.meta.url)), "data", "metrics.sqlite"),
  secret: process.env.SHADOW_PASS_SECRET || process.env.SHADOW_UI_SEED || "",
  // Every worker writes pings into the same file; the first one takes the minute samples.
  sampler: !cluster.isWorker || cluster.worker.id === 1,
  worker: cluster.worker?.id ?? 0,
  gauges: {
    wisp: () => [...wispOpen.values()].reduce((a, b) => a + b, 0),
    wispClients: () => wispOpen.size,
  },
});
// /24 (IPv4) or /64 (IPv6), like the page pass: enough to tell visitors apart, not who they are.
const presenceScope = (ip = "") => {
  const v4 = ip.replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return "4:" + v4.split(".").slice(0, 3).join(".");
  return "6:" + ip.split(":").slice(0, 4).join(":");
};
// Loose: a whole school can share one address, each window pinging once a minute.
const presenceLimit = rateLimit(3000);
app.post("/v1/api/presence", presenceLimit, express.text({ type: "*/*", limit: "1kb" }), (req, res) => {
  let body = {};
  try { body = JSON.parse(req.body || "{}"); } catch {}
  if (body.leave) metrics.leave(body.id);
  else {
    // Signed-in members count as such (the member cookie on this mirror), and their account's "seen".
    let uid = null;
    try { uid = accountService?.userId(req) ?? null; } catch {}
    metrics.ping({ id: body.id, scope: presenceScope(req.ip), ua: req.get("User-Agent") ?? "", host: req.hostname, visible: body.visible, uid });
    if (uid != null) try { accountService.touch(uid); } catch {}
  }
  res.status(204).end();
});
// A game on screen (public/pages/embed/index.html), once a minute: players per game.
app.post("/v1/api/presence/game", presenceLimit, express.text({ type: "*/*", limit: "1kb" }), (req, res) => {
  let body = {};
  try { body = JSON.parse(req.body || "{}"); } catch {}
  metrics.game({ id: body.id, scope: presenceScope(req.ip), ua: req.get("User-Agent") ?? "", game: body.game, label: body.label });
  res.status(204).end();
});
const adminOnly = async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (await Promise.resolve(accountService?.isAdmin(req)).catch(() => false)) return true;
  res.status(403).json({ error: "admin" });
  return false;
};
// Accounts: totals, sign-ups and activity per day, members' games (src/server/accounts).
app.get("/v1/api/admin/members", async (req, res) => {
  if (!(await adminOnly(req, res))) return;
  if (!accountService?.stats) return res.status(404).json({ error: "Accounts aren't enabled on this server." });
  res.json({ ...accountService.stats({ days: 30 }), online: metrics.current().signedIn });
});
// Astra cloud games: demand, also when Astra is off here now (what it logged before).
app.get("/v1/api/admin/cloud", async (req, res) => {
  if (!(await adminOnly(req, res))) return;
  const days = Math.min(Math.max(Math.floor(Number(req.query.days)) || 7, 1), 90);
  res.json({ enabled: !!astra.enabled, ...(await astra.demandSummary(days)) });
});
app.get("/v1/api/admin/metrics", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!(await Promise.resolve(accountService?.isAdmin(req)).catch(() => false))) return res.status(403).json({ error: "admin" });
  res.json(metrics.report(Math.min(720, Math.max(1, Number(req.query.hours) || 24))));
});

// The admin dashboard (public/admin.html, shadow://admin): what this mirror runs, for administrators.
// The dashboard's sections each read their own admin-only route; this one says which exist.
const startedAt = Date.now();
app.get("/v1/api/admin/overview", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!(await Promise.resolve(accountService?.isAdmin(req)).catch(() => false))) return res.status(403).json({ error: "admin" });
  const up = Math.round((Date.now() - startedAt) / 1000);
  res.json({
    host: req.hostname,
    version,
    node: process.version,
    uptime: up < 3600 ? `${Math.round(up / 60)} min` : up < 86400 ? `${Math.round(up / 3600)} h` : `${Math.round(up / 86400)} d`,
    ops: opsInfo && { commit: opsInfo.commit, installedAt: opsInfo.installedAt },
    pass: !!pagePass,
    astra: !!astra.enabled || (await astra.demandSummary(30).then((d) => d.days.some((x) => x.joins || x.starts), () => false)),
    accounts: !!accountService,
  });
});

app.get("/v1/api/version", (req, res) => {
  if (req.query.v && req.query.v != version) {
    res.status(400).send(version);
    return;
  }
  res.status(200).send(version);
});

// Fingerprint shield (public/assets/js/fingerprint-shield.js): the timezone and language that go
// with this server's exit IP, which is what trackers get instead of the user's. Fingerprint Pro and
// others flag a browser whose timezone doesn't match its IP's as a VPN user, so it should be the
// zone of wherever the Wisp traffic leaves from: set SHADOW_EGRESS_TZ (an IANA name) per mirror.
const egressTimezone = (() => {
  const tz = process.env.SHADOW_EGRESS_TZ || "America/Chicago";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    console.warn(`[shadow] SHADOW_EGRESS_TZ "${tz}" isn't an IANA timezone, using America/Chicago`);
    return "America/Chicago";
  }
})();
const egressLanguage = /^[a-z]{2,3}(-[A-Z]{2})?$/.test(process.env.SHADOW_EGRESS_LANG || "") ? process.env.SHADOW_EGRESS_LANG : "en-US";
app.get("/v1/api/egress", (_req, res) => res.set("Cache-Control", "public, max-age=3600").json({ timezone: egressTimezone, language: egressLanguage }));

// Encrypted settings/bookmarks/tabs sync between a user's devices (src/server/sync.js).
app.use("/v1/api/sync", syncRouter());
// Site icons for Shadow's own UI, fetched and cached here instead of by each browser (favicons.mjs).
app.get("/v1/api/favicon", faviconRoute({ dir: join(dirname(fileURLToPath(import.meta.url)), "data", "favicons") }));
// Music (src/server/music.mjs): Spotify sign-in through one auth origin, Apple Music developer tokens,
// and the free Audius catalog. Sign-ins may return to any of Shadow's own domains.
const musicDomain = process.env.SHADOW_DOMAINS ? domainMatcher(process.env.SHADOW_DOMAINS) : null;
app.use("/v1/api/music", musicRouter({
  invidious: invidious.enabled,
  allowReturn: async (origin) => {
    const hostname = new URL(origin).hostname;
    return !!musicDomain?.(hostname) || !!(await accountService?.approvedOrigin?.(origin).catch(() => false));
  },
}));
// Dusq interest survey answers and their admin view (src/server/dusq.mjs).
app.use("/v1/api/dusq", dusqRouter({
  file: join(dirname(fileURLToPath(import.meta.url)), "data", "dusq-interest.jsonl"),
  survey: accountService?.survey,
  isAdmin: (req) => accountService?.isAdmin(req) ?? false,
}));

// Asked for by every page load; the file behind it is read at most once a minute.
let brokenSitesCache = null;
app.get("/v1/api/broken-sites", async (req, res) => {
  if (!brokenSitesCache || Date.now() - brokenSitesCache.at > 60000) {
    try {
      brokenSitesCache = { at: Date.now(), value: await brokenSites() };
    } catch (error) {
      console.error("[broken-sites]", error?.message ?? error);
      brokenSitesCache = { at: Date.now(), value: brokenSitesCache?.value ?? {} };
    }
  }
  res.set("Cache-Control", "public, max-age=300");
  res.status(200).send(brokenSitesCache.value);
});

// Address-bar suggestions fire per keystroke, so they're cached here and in the browser.
const suggestionCache = ttlCache(10 * 60 * 1000, 5000);
const SUGGEST_SOURCES = {
  duckduckgo: {
    url: (q) => `https://duckduckgo.com/ac/?q=${q}&type=list`,
    pick: (body) => (Array.isArray(body?.[1]) ? body[1] : Array.isArray(body) ? body.map((r) => r?.phrase) : []),
  },
  google: {
    url: (q) => `https://suggestqueries.google.com/complete/search?client=firefox&q=${q}`,
    pick: (body) => body?.[1] ?? [],
  },
  yandex: {
    url: (q) => `https://suggest.yandex.com/suggest?part=${q}`,
    pick: (body) => body?.[1] ?? [],
  },
};
// Each new query costs an upstream request from this server's address: limited per client.
app.get("/v1/api/search-suggestions", rateLimit(300), async (req, res) => {
  const engine = String(req.headers.engine ?? "google");
  const source = SUGGEST_SOURCES[engine];
  if (!source) return res.status(400).send("How?");
  const text = String(req.query.query ?? "").trim().slice(0, 200);
  res.set("Vary", "engine");
  if (!text) return res.json([]);

  const key = `${engine}|${text.toLowerCase()}`;
  let results = suggestionCache.get(key);
  if (!results) {
    try {
      const body = await fetchWithTimeout(source.url(encodeURIComponent(text)), {}, 3000).then((r) => r.json());
      results = source
        .pick(body)
        .filter((entry) => typeof entry === "string")
        .slice(0, 10);
      suggestionCache.set(key, results);
    } catch {
      // Suggestions are a nicety: a slow or failing upstream means none, not a 500.
      return res.json([]);
    }
  }
  res.set("Cache-Control", "private, max-age=300");
  res.json(results);
});

// Fetches an extension package from the Chrome Web Store (no CORS headers, so the browser can't).
const CRX_MAX_BYTES = 64 * 1024 * 1024;
app.get("/v1/api/crx/:id", rateLimit(20), async (req, res) => {
  const id = req.params.id;
  if (!/^[a-p]{32}$/.test(id)) {
    return res.status(400).json({ error: "Not a Chrome Web Store extension ID" });
  }
  try {
    const upstream = await fetchWithTimeout(
      `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=138.0&acceptformat=crx2,crx3&x=id%3D${id}%26uc`,
      {},
      30000,
    );
    if (!upstream.ok) {
      return res
        .status(upstream.status === 204 ? 404 : 502)
        .json({ error: "The Chrome Web Store has no package for that ID" });
    }
    const length = upstream.headers.get("content-length");
    if (!upstream.body || length === "0") {
      return res.status(404).json({ error: "The Chrome Web Store has no package for that ID" });
    }
    if (Number(length) > CRX_MAX_BYTES) {
      await upstream.body.cancel().catch(() => {});
      return res.status(413).json({ error: "Extension package is too large" });
    }
    // Streamed, not buffered, so many simultaneous installs don't eat memory.
    res.set("Content-Type", "application/x-chrome-extension");
    res.set("Cache-Control", "public, max-age=3600");
    if (length) res.set("Content-Length", length);
    let sent = 0;
    const body = Readable.fromWeb(upstream.body);
    body.on("data", (chunk) => {
      if ((sent += chunk.length) > CRX_MAX_BYTES) body.destroy(new Error("package too large"));
    });
    body.on("error", () => res.destroy());
    res.on("close", () => body.destroy());
    body.pipe(res);
  } catch (error) {
    console.error("[crx]", error);
    if (res.headersSent) return res.destroy();
    res.status(502).json({ error: "Could not reach the Chrome Web Store" });
  }
});

// Live Web Store metadata (name, icon, description), scraped from the public page and cached.
const EXT_META_TTL = 6 * 60 * 60 * 1000; // 6h
const extMetaCache = ttlCache(EXT_META_TTL, 5000); // id -> data
app.get("/v1/api/ext-meta/:id", rateLimit(120), async (req, res) => {
  const id = req.params.id;
  if (!/^[a-p]{32}$/.test(id)) return res.status(400).json({ error: "Bad extension ID" });

  const hit = extMetaCache.get(id);
  if (hit === null) return res.status(404).json({ error: "Not found in the Web Store" });
  if (hit) {
    res.set("Cache-Control", "public, max-age=21600");
    return res.json(hit);
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const page = await fetch(`https://chromewebstore.google.com/detail/${id}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ShadowStore/1.0)", "Accept-Language": "en" },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (page.status === 404) extMetaCache.set(id, null); // so made-up IDs don't each cost a scrape
    if (!page.ok) return res.status(page.status === 404 ? 404 : 502).json({ error: "Not found in the Web Store" });

    const $ = cheerio.load(await page.text());
    const pick = (sel, attr) => $(sel).attr(attr)?.trim() || "";
    const metaName = pick('meta[property="og:title"]', "content").replace(/\s*-\s*Chrome Web Store\s*$/i, "");
    const data = {
      id,
      name: metaName || null,
      // The page's own icon URL asks for a JPEG on white: the original PNG instead (webstore.mjs).
      icon: storeIcon(pick('meta[property="og:image"]', "content")) || null,
      description: pick('meta[property="og:description"]', "content") || null,
      url: pick('meta[property="og:url"]', "content") || `https://chromewebstore.google.com/detail/${id}`,
    };
    if (!data.name && !data.icon) return res.status(502).json({ error: "Could not parse store page" });
    // Removed items redirect to the store home with generic tags. Treat as not found.
    if (data.name === "Chrome Web Store" || /chromewebstore\.google\.com\/?$/.test(data.url)) {
      extMetaCache.set(id, null);
      return res.status(404).json({ error: "Not found in the Web Store" });
    }
    extMetaCache.set(id, data);
    res.set("Cache-Control", "public, max-age=21600");
    res.json(data);
  } catch (error) {
    console.error("[ext-meta]", error?.name || error);
    res.status(502).json({ error: "Could not reach the Chrome Web Store" });
  }
});

// Live Web Store listings for shadow://store: a search (q) or a category (cat), a page at a time
// (token: the previous page's `next`). src/server/webstore.mjs.
const storeListCache = ttlCache(10 * 60 * 1000, 500);
app.get("/v1/api/ext-search", rateLimit(60), async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const cat = typeof req.query.cat === "string" ? req.query.cat : "";
  const token = typeof req.query.token === "string" ? req.query.token : "";
  if ((!q && !cat) || (cat && !/^[a-z_]{2,40}\/[a-z_]{2,40}$/.test(cat)) || (token && !/^[\w=-]{10,400}$/.test(token))) {
    return res.status(400).json({ error: "Bad search" });
  }
  const key = JSON.stringify([q.toLowerCase(), cat, token]);
  const hit = storeListCache.get(key);
  if (hit) return res.json(hit);
  try {
    const page = await storeListing({ q, cat, token: token || null });
    storeListCache.set(key, page);
    res.set("Cache-Control", "public, max-age=600");
    res.json(page);
  } catch (e) {
    console.error("[ext-search]", e?.message ?? e);
    res.status(502).json({ error: "Could not reach the Chrome Web Store" });
  }
});

// AI STUFF

const AI_SYSTEM = "You are ShadowAssistant, a helpful assistant inside the Shadow browser. When given a screenshot, answer about what is on the screen.";
// WAVEAI_KEYS=key1, key2, ...: requests take turns; see aiKeyPool for when a key is dropped.
const aiKeys = aiKeyPool((process.env.WAVEAI_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean));
if (!aiKeys.order().length) console.warn("[ai] WAVEAI_KEYS is not set: the AI page will answer 503");
// Messages per user: per client (account, else IP or IPv6 /64) plus a server-wide daily budget that bounds the bill
// however many clients a caller fakes. Counts are per process (per worker with SHADOW_WORKERS).
// Each plan's caps live in AI_TIERS (src/server/ai.mjs): Free is a hard daily message count (screen
// questions included, they're /ask requests too); Booster, Plus and Premium add a token allowance.
const aiLimits = aiLimiter({
  perMinute: AI_TIERS.free.perMinute,
  perDay: AI_TIERS.free.perDay,
  tiers: AI_TIERS,
  globalPerDay: 5000,
  perClientInFlight: 3,
  globalInFlight: 24,
});
if (!process.env.CSRF_SECRET) console.warn("[ai] CSRF_SECRET is not set: using a random one, so AI page tokens break on restart and differ between workers");
const csrfSecret = process.env.CSRF_SECRET || randomBytes(32).toString("hex");

// Stateless: the CSRF cookie + header pair proves the caller loaded the AI page.
const { generateToken, validateRequest } = doubleCsrf({
  getSecret: () => csrfSecret,
  cookieName: "_ai_csrf",
  cookieOptions: { sameSite: "strict", secure: process.env.NODE_ENV === "production" },
  size: 64,
  getTokenFromRequest: (req) => req.headers["x-csrf-token"],
});

// Middleware to protect routes
// csrf-csrf v3 returns false here instead of throwing.
const csrfProtection = (req, res, next) =>
  validateRequest(req) ? next() : res.status(403).json({ error: "Invalid CSRF token" });

// Route to get CSRF token
// Flood guard for the AI routes, before any parsing or account lookups: per network (IP, IPv6 /64),
// generous because a whole school can share one address. Fair use per person is aiLimits' job.
const aiFlood = rateLimit(300, "Too many requests from your network; wait a minute.");

/** The visitor's Shadow AI plan (a key of AI_TIERS), from their account's perks. Shadow
 * administrators get Premium's. */
const aiTier = async (req) => {
  if (!accountService) return "free";
  if (await accountService.isAdmin(req).catch(() => false)) return "premium";
  return aiTierOf((feature) => accountService.allowed(req, feature));
};

// The AI page's first call. The plan only decides what the page shows (locks, the upload button,
// the usage card); /ask enforces it.
app.get("/csrf-token", aiFlood, cookieParser(), async (req, res) => {
  const tier = await aiTier(req);
  // A cookie from an earlier secret (CSRF_SECRET unset, then a restart) gets replaced instead of throwing.
  res.json({
    csrfToken: generateToken(req, res, false, false),
    tier,
    uploads: AI_TIERS[tier].uploads,
    usage: aiLimits.usage(aiClient(req.ip, accountService?.userId(req)), tier),
  });
});

// Screenshots are sent inline (a 1280px JPEG is well under 2 MB as base64). Plans with uploads (PDFs
// and images, inline too) get more room; the page keeps each PDF under 4 MB.
const aiJson = express.json({ limit: "2mb" });
const aiJsonUploads = express.json({ limit: "16mb" });
app.post(
  "/ask",
  aiFlood, // cheap first line, before any parsing
  cookieParser(),
  csrfProtection,
  async (req, res, next) => {
    const tier = await aiTier(req);
    res.locals.tier = tier;
    const client = aiClient(req.ip, accountService?.userId(req));
    const release = aiLimits.take(client, tier);
    if (typeof release === "string") return res.status(429).json({ error: release, usage: aiLimits.usage(client, tier) });
    res.locals.usage = () => aiLimits.usage(client, tier); // after the answer: what the usage card shows
    // Fires on finish, error and client abort alike. An answer that never came doesn't use up the day's messages.
    res.on("close", () => {
      if (res.statusCode !== 200) release.refund();
      release();
    });
    res.locals.release = release;
    next();
  },
  (req, res, next) =>
    (AI_TIERS[res.locals.tier].uploads ? aiJsonUploads : aiJson)(req, res, (err) =>
      err
        ? res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? "That's too much to send at once; try fewer or smaller files." : "Invalid request." })
        : next(),
    ),
  async (req, res) => {
    const tier = res.locals.tier;
    const uploads = AI_TIERS[tier].uploads;
    const messages = checkAiMessages(req.body?.messages, uploads);
    if (!messages) {
      // Fine with an upload plan's allowance: it's an upload from someone whose plan has none.
      if (!uploads && checkAiMessages(req.body?.messages, true)) return res.status(403).json({ error: "Uploading files needs Shadow Plus or Shadow Premium." });
      // Most likely a rejected upload: say what's allowed rather than "invalid".
      const raw = JSON.stringify(req.body?.messages ?? "");
      if (uploads && /"type":"(file|image_url)"/.test(raw))
        return res.status(400).json({ error: "That file can't be sent. Images and PDFs must be real ones, under 3 MB and 4 MB, and PDFs can't contain scripts or attached files." });
      return res.status(400).json({ error: "Invalid messages." });
    }
    const model = req.body.model;
    if (!Object.hasOwn(AI_MODELS, model)) return res.status(400).json({ error: "Unknown model." });
    if (!tierAllows(tier, model)) {
      const needs = AI_TIERS[AI_MODELS[model].tier].name;
      return res.status(403).json({ error: `That model needs the ${needs} plan or higher. Pick another one.` });
    }
    if (!AI_MODELS[model].vision && hasImages(messages)) return res.status(400).json({ error: "This model can't see images; pick another one." });
    if (!AI_MODELS[model].files && hasFiles(messages)) return res.status(400).json({ error: "This model can't read PDFs; pick another one." });
    const keys = aiKeys.order();
    if (!keys.length) return res.status(503).json({ error: "AI is not available right now." });

    try {
      const body = JSON.stringify({
        model,
        messages: [{ role: "system", content: AI_SYSTEM }, ...messages],
        max_tokens: AI_TIERS[tier].maxTokens, // caps cost per request
        // Thinking models otherwise spend the whole max_tokens reasoning and return no answer.
        reasoning_effort: "low",
      });
      let response, dropped;
      for (const key of keys) {
        try {
          response = await fetchWithTimeout(
            "https://api.usewave.ai/v1/chat/completions",
            { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` }, body },
            120000,
          );
        } catch (error) {
          // A dropped connection (ECONNRESET) is worth one more try; a 2-minute timeout is not.
          if (error?.name === "TimeoutError") throw error;
          console.warn(`[ai] key #${key.n}: ${error?.cause?.code ?? error?.message}, trying the next`);
          dropped = error;
          response = undefined; // an earlier key's 429 body is already cancelled
          continue;
        }
        aiKeys.report(key, response.status);
        // Bad, out of credit or rate limited: this key can't serve it, the next one may.
        if (![401, 402, 403, 429].includes(response.status)) break;
        console.warn(`[ai] key #${key.n} got ${response.status}, trying the next`);
        await response.body?.cancel();
      }
      if (!response) throw dropped;
      const data = await response.json().catch(() => null);
      const used = data?.usage?.total_tokens;
      res.locals.release.spend(used); // billed even when the answer is unusable
      const content = data?.choices?.[0]?.message?.content;
      if (response.ok && !content && data?.choices?.[0]?.finish_reason === "length") {
        return res.status(502).json({ error: "The answer ran too long. Ask for something shorter, or split the question." });
      }
      // Provider errors stay in the server log: they can name the provider, key or account.
      if (!response.ok || typeof content !== "string" || !content) {
        console.error("[ai]", response.status, data?.error ?? data);
        return res.status(502).json({ error: response.status === 429 ? "AI is busy; try again shortly." : "AI request failed." });
      }
      res.json({ message: content.trim(), usage: res.locals.usage() });
    } catch (error) {
      console.error("[ai]", error?.message ?? error);
      if (!res.headersSent) res.status(502).json({ error: "AI request failed." });
    }
  },
);

// The list changes about weekly; scrape it once a day, not once per visitor.
let userAgentsCache = null;
app.get("/v1/api/user-agents", async (req, res) => {
  if (!userAgentsCache || Date.now() - userAgentsCache.at > 24 * 60 * 60 * 1000) {
    try {
      const page = await fetchWithTimeout("https://useragents.me/", {}, 8000).then((r) => r.text());
      const $ = cheerio.load(page);
      const value = $("#most-common-desktop-useragents-json-csv > div:eq(0) > textarea").val();
      if (!value) throw new Error("list not found in the page");
      userAgentsCache = { at: Date.now(), value };
    } catch (error) {
      console.error("[user-agents]", error?.message ?? error);
      if (!userAgentsCache) return res.status(502).send("[]");
    }
  }
  res.set("Cache-Control", "public, max-age=3600");
  res.send(userAgentsCache.value);
});

// Proxied script/style/image loads from iframes the service worker doesn't control (see the module).
app.use(
  subresourceFallback({
    configFor: (host) => obfuscation?.proxyConfig(host) ?? { prefix: "/~/s/", codecKey: "" },
    allowPrivate: process.env.WISP_ALLOW_PRIVATE === "1",
    limit: rateLimit(600),
  }),
);

app.use(notFound);
// Every 404 page a visitor can reach. With obfuscation on it goes through the decoy's gate: until the
// visitor holds a page pass it is the decoy site's 404, never Shadow's, which would name the site.
function notFound(req, res) {
  if (obfuscation) return obfuscation.notFound(req, res);
  res.status(404);
  res.sendFile(join(publicPath, "404.html"));
}

// Block port 25 so the server's IP doesn't get blacklisted for spam. Everything else stays open.
wisp.options.port_blacklist = [25];
// Open streams per connection (all of a browser's tabs share one): far above what browsing needs,
// so one client can't hold thousands of upstream sockets open.
wisp.options.stream_limit_total = Number(process.env.SHADOW_WISP_STREAMS) || 1024;
// One address family for every connection a page makes. On dual-stack hosts "verbatim" lets one
// request leave over IPv6 and the next over IPv4, and sites that tie a flow to the client IP
// (Discord's QR login ticket, Roblox's HUMAN check) reject the second leg. SHADOW_DNS_ORDER=verbatim
// or ipv6first to change it.
wisp.options.dns_result_order = process.env.SHADOW_DNS_ORDER || "ipv4first";
// wisp-js passes that as `order`, which Node's dns.lookup ignores, so egress followed the OS resolver
// (often IPv6 first) and the page's traffic could leave on two address families: HUMAN's check on
// Roblox's sign-in treats that as two networks. The process default is what every lookup uses.
setDefaultResultOrder(process.env.SHADOW_DNS_ORDER || "ipv4first");
// Local development only: lets the proxy reach localhost / LAN targets.
if (process.env.WISP_ALLOW_PRIVATE === "1") {
  wisp.options.allow_loopback_ips = true;
  wisp.options.allow_private_ips = true;
}

// The same client-IP rule as Express's: Caddy's X-Forwarded-For, trusted only from loopback.
const upgradeIp = (req) => {
  const peer = req.socket.remoteAddress ?? "";
  const loopback = peer === "::1" || peer.startsWith("127.") || peer === "::ffff:127.0.0.1";
  return (loopback && req.headers["x-forwarded-for"]?.split(",").pop().trim()) || peer;
};
// Open wisp connections per client (IPv6 by /64). Loose, since a whole school can share one address;
// it stops one machine from opening thousands of them.
const WISP_PER_IP = Number(process.env.SHADOW_WISP_PER_IP) || 256;
const wispOpen = new Map();
// Counts one more open wisp connection for this client, or refuses at the limit.
function admitWisp(socket, req) {
  const key = clientKey(upgradeIp(req));
  const open = wispOpen.get(key) ?? 0;
  if (open >= WISP_PER_IP) return false;
  wispOpen.set(key, open + 1);
  socket.once("close", () => {
    const left = (wispOpen.get(key) ?? 1) - 1;
    if (left > 0) wispOpen.set(key, left);
    else wispOpen.delete(key);
  });
  return true;
}

// WebTransport for proxied pages whose network blocks the real host (public/assets/js/webtransport-shim.js).
const relayWebTransport = createWebTransportRelay({
  allowRoblox: () => false,
  /*
  allowRoblox: async (req, ticket) => {
    if (!accountService || accountService.publicRoblox()) return true;
    if (tickets.verify(ticket)) return true;
    try {
      return !!req && !!(await accountService.allowed(req, "roblox"));
    } catch {
      return false;
    }
  },
  */
  allowPrivate: process.env.WISP_ALLOW_PRIVATE === "1",
  perIp: Number(process.env.SHADOW_WT_PER_IP) || 4,
  max: Number(process.env.SHADOW_WT_MAX) || 2000,
  ipOf: upgradeIp,
});

// The same relay over HTTP/3 (UDP), so game datagrams aren't held up behind TCP (src/server/h3-relay.mjs).
// Pages ask /v1/api/relay-h3 where it is and fall back to the WebSocket above when UDP doesn't get through.
server.once("listening", () => {
  startH3Relay({ relay: relayWebTransport, port: server.address().port })
    .then((r) => (h3Relay = r))
    .catch((e) => console.warn("[h3-relay] off:", e.message));
});

// Admin dashboard live feed (public/assets/js/admin.js): new passes, gate failures and support codes
// as they happen, and the traffic numbers every 10 seconds. Same-origin, signed-in administrators only; re-checked every few minutes.
const ADMIN_LIVE_PATH = "/v1/api/admin/live";
const adminLive = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
async function openAdminLive(req, socket, head) {
  const refuse = (status) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  let origin = null;
  try { origin = new URL(req.headers.origin).host; } catch {}
  if (!origin || origin !== req.headers.host) return refuse("403 Forbidden");
  const isAdmin = () => accountService?.isAdmin(req).then(Boolean, () => false) ?? false;
  if (!(await isAdmin())) return refuse("403 Forbidden");
  if (socket.destroyed) return;
  adminLive.handleUpgrade(req, socket, head, (ws) => {
    const send = (event) => {
      if (ws.readyState === ws.OPEN && ws.bufferedAmount < 1 << 20) ws.send(JSON.stringify(event));
    };
    const offs = [pagePass?.live?.(send), metrics.subscribe(send)].filter(Boolean);
    const off = () => offs.forEach((f) => f());
    // Pings keep proxies from closing an idle feed; the admin check drops one whose admin lost access.
    const ping = setInterval(() => ws.ping(), 25_000);
    const recheck = setInterval(async () => (await isAdmin()) || ws.close(4403, "no longer an administrator"), 300_000);
    ws.on("close", () => {
      off();
      clearInterval(ping);
      clearInterval(recheck);
    });
    ws.on("error", () => ws.terminate());
    ws.send(JSON.stringify({ type: "hello", at: Date.now() }));
  });
}

server.on("upgrade", (req, socket, head) => {
  try { watchRequest(req, true); } catch {}
  if (accountService?.isLoginHost(req.headers.host)) return socket.end();
  if (req.url.split("?")[0] === ADMIN_LIVE_PATH) return void openAdminLive(req, socket, head).catch(() => socket.destroy());
  // Relay-only hosts: their secret path tunnels to FinalWisp, anything else is refused.
  if (relayHosts.upgrade(req, socket, head, upgradeIp(req), admitWisp)) return;
  // The Host header without its port (also for [ipv6]:port).
  const wispPath = obfuscation?.wispPath(req.headers.host?.replace(/:\d+$/, "")) ?? "/g4n8q2x/";
  const path = req.url.split("?")[0];
  if (astra.enabled && astra.upgrade(req, socket, head, req.headers.host?.replace(/:\d+$/, "") ?? "")) return;
  if (path.endsWith(wispPath + "wt")) relayWebTransport(req, socket, head);
  else if (req.url.endsWith(wispPath)) {
    if (!admitWisp(socket, req)) return socket.destroy();
    wisp.routeRequest(req, socket, head);
  }
  else socket.end();
});

server.on("listening", () => {
  const address = server.address();
  console.log(
    "\n\n\n\x1b[35m\x1b[2m\x1b[1m%s\x1b[0m\n",
    `Shadow ${version} has started!\nSprinting on port ${address.port}`,
  );

  setTimeout(function () {
    console.log("\n");
  }, 750);
  setTimeout(function () {
    console.log("\n");
  }, 1000);
  setTimeout(function () {
    console.log(`
┌────────────┬─────────────┬────────────┐
│ Wisp       │ Site        │ API's      │
├────────────┼─────────────┼────────────┤
│ \x1b[32mrunning   \x1b[0m │ \x1b[32mrunning    \x1b[0m │ \x1b[32mrunning    \x1b[0m│
└────────────┴─────────────┴────────────┘
`);
  }, 1500);
});

server.listen(process.argv[2] || port);
