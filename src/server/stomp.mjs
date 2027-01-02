// STomp (Fracital/powerMouse, vendor/stomp/) as a second proxy engine. Shadow shows Roblox's sites
// through it instead of Scramjet: HUMAN's (PerimeterX) press-and-hold challenge on Roblox's login
// runs under STomp and crashes under Scramjet's rewriter ("reading 'pti'"). Everything else stays
// on Scramjet. The page side is public/assets/js/stomp-engine.js.
//
// The layout follows the obfuscation (obfuscation.mjs): with it on, STomp lives in a seeded
// directory and every file it serves has a seeded name. STomp takes those names from the host
// (init.assets) and requests nothing else, so no URL carries a package or file name. Its globals
// (init.names) are minted per origin by STomp itself, and the error page's global gets a seeded
// name. With obfuscation off it is plain /stomp/ with the dist names. Files are streamed from
// node_modules, not held in memory: the dist is tens of MB.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const stompDist = require("@sysce/stomp/path").stompPath;
const epoxyDist = dirname(require.resolve("stomp-epoxy"));
const h3Dist = fileURLToPath(new URL("../../vendor/stomp/h3/", import.meta.url));
const clientDir = fileURLToPath(new URL("../client/", import.meta.url));

// STomp's init.assets keys and their dist files (StompController.DEFAULT_ASSETS). callPage is no
// file: STomp's service worker answers it (dialing's call page).
const ASSETS = {
  serviceWorker: "serviceWorker.js",
  injectDocument: "injectDocument.js",
  injectWorker: "injectWorker.js",
  injectDocumentFull: "injectDocumentFull.js",
  injectWorkerFull: "injectWorkerFull.js",
  controllerFrame: "controllerFrame.html",
  controllerFrameScript: "controllerFrame.js",
  siteFrameScript: "siteFrame.js",
  transportWorker: "transportWorker.js",
  rtcWorker: "rtcWorker.js",
  rtc: "rtc.wasm",
  rtcStack: "rtcStack.js",
  extensionsRuntime: "extensionsRuntime.js",
  rewriteWorker: "rewriteWorker.js",
  core: "core.wasm",
  blocker: "blocker.wasm",
  adblockResources: "adblock-resources.json",
  adblockSnapshot: "adblock-snapshot.dat.gz",
  rewriterLib: "rewriterLib.js",
  omnibox: "omnibox.js",
  callPage: "k3v9.html",
};
// STomp takes its WebTransport module from this path beside the transport.
const H3_PATH = "h3/stomp_h3.js";
// Files only Shadow's page asks for: the controller module and the transport. The transport and the
// WebTransport module are Shadow's (src/client/), around the epoxy and stomp-h3 builds STomp pins.
const HOST_FILES = {
  controller: "controller.mjs", transport: "transport.mjs", epoxy: "epoxy.mjs", epoxyWasm: "epoxy.wasm", epoxySimd: "epoxy-simd.wasm",
  h3: H3_PATH, h3Client: "h3/client.js", h3Wasm: "h3/stomp_h3_bg.wasm",
};

const TYPES = { js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", json: "application/json", html: "text/html", gz: "application/octet-stream" };
const extOf = (name) => name.slice(name.lastIndexOf(".") + 1);

const diskFile = (key) =>
  key === "controller" ? join(stompDist, "controller.mjs")
  : key === "transport" ? join(clientDir, "stomp-transport.js")
  : key === "h3" ? join(clientDir, "stomp-h3.js")
  : key === "h3Client" ? join(h3Dist, "stomp_h3.js")
  : key === "h3Wasm" ? join(h3Dist, "stomp_h3_bg.wasm")
  : key === "epoxy" ? join(epoxyDist, "index.mjs")
  : key === "epoxyWasm" ? join(epoxyDist, "epoxy.wasm")
  : key === "epoxySimd" ? join(epoxyDist, "epoxy-simd.wasm")
  : join(stompDist, ASSETS[key]);

let epoxySource;
/** The pinned epoxy module, its two wasm files renamed (it loads them beside itself by name). */
function epoxyModule(wasm, simd) {
  epoxySource ??= readFileSync(diskFile("epoxy"), "utf8");
  if (wasm === HOST_FILES.epoxyWasm && simd === HOST_FILES.epoxySimd) return epoxySource;
  let text = epoxySource;
  for (const [from, to] of [[`"${HOST_FILES.epoxyWasm}"`, `"${wasm}"`], [`"${HOST_FILES.epoxySimd}"`, `"${simd}"`], ["taking epoxy.wasm:", "taking the fallback:"]]) {
    if (text.split(from).length !== 2) throw new Error(`[stomp] epoxy module: expected this once, check it after updating vendor/stomp/: ${from}`);
    text = text.replace(from, () => to);
  }
  return text;
}

const bundles = new Map();
/** One of Shadow's own modules (transport, h3), its "shadow:<file>" imports turned into `urls`. */
function shadowModule(key, urls) {
  if (!bundles.has(key)) {
    const { outputFiles } = buildSync({ entryPoints: [diskFile(key)], bundle: true, write: false, format: "esm", minify: true, legalComments: "none", external: ["shadow:*"] });
    bundles.set(key, outputFiles[0].text);
  }
  return bundles.get(key).replace(/"shadow:(\w+)"/g, (_, file) => JSON.stringify(urls[file]));
}

/** A STomp script that loads the WebTransport module by H3_PATH, with its name in this layout. */
function withH3Name(text, name) {
  if (name === H3_PATH) return text;
  if (!text.includes(H3_PATH)) throw new Error(`[stomp] expected ${H3_PATH} in STomp's scripts; check it after updating vendor/stomp/`);
  return text.replaceAll(H3_PATH, name);
}
let transportWorkerSource;
/**
 * STomp's transport worker, giving a session that runs in a thread of its own (src/client/stomp-h3.js) the
 * page's port to serve. `gameThreads` tells that module so.
 */
function stompTransportWorker() {
  if (transportWorkerSource) return transportWorkerSource;
  const text = readFileSync(diskFile("transportWorker"), "utf8");
  const serve = /,([\w$]+)\(([\w$]+),([\w$]+)\),(?=\[\{result:"success",protocol:\2\.protocol,maxDatagramSize:)/g;
  const found = text.match(serve) ?? [];
  if (found.length !== 1) throw new Error(`[stomp] transportWorker.js: expected one place that serves a session, found ${found.length}; check it after updating vendor/stomp/`);
  return (transportWorkerSource = "self.gameThreads=1;" + text.replace(serve, (_, own, session, port) => `,${session}.serve?${session}.serve(${port}):${own}(${session},${port}),`));
}

// STomp's worker and controller as Shadow serves them: STomp's worker runs inside Shadow's own
// (public/sw.js imports it), one service worker for the origin.
let workerSource;
/**
 * STomp's worker, reading its scope from the host worker. It takes `self.registration.scope` as its
 * directory everywhere; inside Shadow's worker that is "/", so it reads self.__shadowStompScope
 * (set by sw.js to STomp's directory) first.
 */
function stompWorker() {
  workerSource ??= readFileSync(diskFile("serviceWorker"), "utf8");
  const parts = workerSource.split("self.registration.scope");
  if (parts.length < 6) throw new Error("[stomp] serviceWorker.js: fewer self.registration.scope reads than expected; check it after updating vendor/stomp/");
  return parts.join("(self.__shadowStompScope||self.registration.scope)");
}
let controllerSource;
/**
 * STomp's controller, taking Shadow's worker as its own. It only listens to a worker whose script is
 * in its directory: a revive (the worker was stopped while idle and lost its controllers) from
 * Shadow's /sw.js would be ignored and STomp's pages would stop loading. Any worker of this origin
 * is Shadow's (the shell unregisters STomp's old one of its own).
 */
function stompController() {
  controllerSource ??= readFileSync(diskFile("controller"), "utf8");
  const ours = /\{return ([A-Za-z_$][\w$]*)\.scriptURL\.startsWith\(this\.directory\.href\)\}/g;
  const found = controllerSource.match(ours) ?? [];
  if (found.length !== 1) throw new Error(`[stomp] controller.mjs: expected one worker ownership test, found ${found.length}; check it after updating vendor/stomp/`);
  return controllerSource.replace(ours, (_, w) => `{return ${w}.scriptURL.startsWith(this.directory.href)||new URL(${w}.scriptURL).origin===location.origin}`);
}

/**
 * Server settings the page follows:
 *   SHADOW_STOMP=off        Roblox goes through Scramjet like every other site.
 *   SHADOW_STOMP_HOSTS      comma-separated domains (subdomains included) shown through STomp.
 *                           Default: roblox.com, ro.blox.com. HUMAN's hosts need no entry: they
 *                           load inside Roblox's pages, which STomp already has.
 *   SHADOW_STOMP_DIAL=0     classic frames (navigated to STomp's routes) instead of dialing.
 */
function stompSettings() {
  const out = {};
  if (process.env.SHADOW_STOMP === "off") out.off = true;
  const hosts = (process.env.SHADOW_STOMP_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter((h) => /^[a-z0-9.-]+$/.test(h));
  if (hosts.length) out.hosts = hosts;
  if (process.env.SHADOW_STOMP_DIAL === "0") out.dial = false;
  return out;
}

/**
 * Where STomp lives for one site. `name(label, length)` is the site's seeded word maker (null with
 * obfuscation off); `taken` holds first path segments already in use.
 * Returns { directory, client, files, worker } where `client` goes to the page in /v1/api/config,
 * `files` maps a name inside the directory to { key, file, type, body? } and `worker` is the
 * [directory, script] Shadow's sw.js imports.
 */
export function stompLayout(name = null, taken = new Set()) {
  let directory = "/stomp/";
  const names = {};
  if (name) {
    let dir;
    for (let n = 0; !dir || taken.has(dir); n++) dir = name(`stompdir${n}`, 6);
    directory = `/${dir}/`;
    const used = new Set();
    for (const key of [...Object.keys(ASSETS), ...Object.keys(HOST_FILES)]) {
      const ext = extOf(ASSETS[key] ?? HOST_FILES[key]).replace("mjs", "js").replace("gz", "bin");
      let file;
      for (let n = 0; !file || used.has(file); n++) file = `${name(`stomp:${key}:${n}`, 10)}.${ext}`;
      used.add(file);
      names[key] = file;
    }
  } else Object.assign(names, ASSETS, HOST_FILES);

  const urls = Object.fromEntries(Object.entries(names).map(([key, file]) => [key, directory + file]));
  const files = new Map();
  for (const key of [...Object.keys(ASSETS), ...Object.keys(HOST_FILES)]) {
    if (key === "callPage") continue; // the service worker's, never the server's
    const entry = { key, file: diskFile(key), type: TYPES[extOf(ASSETS[key] ?? HOST_FILES[key])] };
    if (key === "epoxy") entry.body = () => epoxyModule(names.epoxyWasm, names.epoxySimd);
    if (key === "transport" || key === "h3") entry.body = () => shadowModule(key, urls);
    if (key === "transportWorker") entry.body = () => withH3Name(stompTransportWorker(), names.h3);
    if (key === "serviceWorker") entry.body = stompWorker;
    if (key === "controller") entry.body = () => withH3Name(stompController(), names.h3);
    files.set(names[key], entry);
    // The dist names too, inside the same (seeded) directory: STomp falls back to them where a
    // code path has no init.assets at hand, and a 404 there would break a page.
    const known = ASSETS[key] ?? (key === "h3" ? H3_PATH : null);
    if (known && !files.has(known)) files.set(known, entry);
  }

  const assets = {};
  if (name) for (const key of Object.keys(ASSETS)) assets[key] = names[key];
  const client = { dir: directory, assets, controller: names.controller, transport: names.transport, ...stompSettings() };
  if (name) client.error = `$${name("stomp:error", 9)}`;
  return { directory, client, files, worker: [directory, names.serviceWorker] };
}

/**
 * Serves STomp's files. `layoutFor(hostname)` returns that site's stompLayout(). Mounted ahead of
 * Shadow's own static files.
 */
export function installStomp(app, layoutFor) {
  const bodies = new Map(); // generated bodies (the renamed epoxy module), per layout entry
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const layout = layoutFor(req.hostname);
    if (!req.path.startsWith(layout.directory)) return next();
    const entry = layout.files.get(req.path.slice(layout.directory.length));
    if (!entry) return next();
    // Never in the root service worker's static cache (public/sw.js skips "private"): STomp's
    // builds must match its service worker's, and a hashed URL (STomp adds ?<build hash> to the
    // files it starts) is the only kind that may be kept long.
    const hashed = Object.keys(req.query).length > 0;
    res.set("Cache-Control", hashed ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate");
    res.vary("Host");
    res.type(entry.type);
    if (entry.body) {
      let body = bodies.get(entry);
      if (body === undefined) bodies.set(entry, (body = entry.body()));
      return res.send(body);
    }
    res.sendFile(entry.file, { cacheControl: false, dotfiles: "deny" }, (error) => error && next(error));
  });
}
