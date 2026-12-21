// Builds Shadow as one file: an .svg and an .html that each hold the whole site, plus a small
// loader .js that has to sit in the same folder (any folder, or the host's root).
//
//   npm run singlefile -- --wisp wss://relay.example.com/,wss://relay2.example.net/
//
// Options
//   --wisp <urls>           relays, comma separated, tried in this order (env SHADOW_SINGLEFILE_WISP).
//                           A bare hostname added with `npm run relay -- add` gets its secret path filled in
//   --wisp-fallback <urls>  more relays, one tried after every two of --wisp
//   --api <origin>          a Shadow server whose routes (search suggestions, favicons, store, sync)
//                           are reached through the relay connection; without it those features are off
//   --games <url>           where game files come from (default <api>/books/files/), also through the relay
//   --name <word>           file name (default: a random word)
//   --out <dir>             output folder (default dist/singlefile)
//   --format svg,html       which files to write (default both)
//   --seed <text>           the obfuscation seed (default: random, so every build looks different)
//   --lite                  smaller images (re-encoded as WebP)
//   --external <pack url>   a small file that downloads the site over the relay from <pack url>
//                           (see --pack) instead of carrying it, and picks up updates by itself
//   --pack                  writes the pack an external build downloads (dist/singlefile/pack/)
//   --cdn <jsDelivr folder> builds the site for upload to that jsDelivr folder, plus launchers
//   --count <n>             how many launchers to write with --cdn (default 1)
//
// What's different from serving Shadow: every build gets its own obfuscation seed (DOM names, asset
// paths, proxy prefix and codec, runtime names, font cipher), the site is gzipped, AES-GCM encrypted
// and base91 encoded (no readable strings, no gzip header), the relay list is masked, and the loader
// is obfuscated. The build fails if a relay or API host, or a giveaway word, is readable in a file.
import { createCipheriv, createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gunzipSync, gzipSync } from "node:zlib";
import { transform } from "esbuild";
import { build as buildDist, isBuilt } from "./build.mjs";
import { __testing, resolveCloak } from "../src/server/obfuscation.mjs";
import { runtimeFiles } from "../src/server/runtime-files.mjs";
import { loadState as loadRelays, registeredRelay } from "./wisp-relay.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "public");
const srcDir = join(root, "src", "singlefile");
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

// ---------------------------------------------------------------- options
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i !== -1) return args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : "";
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
};
const flag = (name) => args.includes(`--${name}`);
const fail = (message) => {
  console.error(`singlefile: ${message}`);
  process.exit(1);
};
let relayState;
const relayList = (text) =>
  (text ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => registeredRelay(entry, (relayState ??= loadRelays())) ?? entry)
    .map((entry) => {
      let url;
      try {
        url = new URL(/^wss?:\/\//i.test(entry) ? entry : `wss://${entry}`);
      } catch {
        fail(`"${entry}" is not a relay address`);
      }
      if (!/^wss?:$/.test(url.protocol)) fail(`"${entry}" must start with ws:// or wss://`);
      if (!url.pathname.endsWith("/")) fail(`the path of "${entry}" must end with "/"`);
      return url.href;
    });

const WORDS = (
  "amber anchor apple arbor aspen atlas autumn badge basin beacon birch blossom bolt branch breeze brook " +
  "cabin canyon cedar chalk chart cider cinder citrus clover cobalt comet copper coral cotton crane crest " +
  "dawn delta dune echo ember fable falcon fern field flint forest frost garnet glacier grove harbor hazel " +
  "heron hollow indigo iris island ivory jade juniper kernel lagoon lantern laurel ledger lemon linen lotus " +
  "maple marble meadow mesa mint morrow moss nectar north oak oasis ocean olive onyx orbit orchid otter " +
  "pebble pepper pine planet plaza poppy prairie quartz quill raven reef ridge river robin saffron sage " +
  "shore slate spruce summit sunset tango thistle tidal timber topaz trail tulip tundra valley velvet vista " +
  "walnut willow winter yarrow zephyr"
).split(" ");
const word = () => WORDS[randomInt(WORDS.length)];
const hex = (n) => randomBytes(n).toString("hex");

const external = opt("external", null);
const packOnly = flag("pack");
const cdn = opt("cdn", null);
const relays = { p: relayList(opt("wisp", process.env.SHADOW_SINGLEFILE_WISP)), f: relayList(opt("wisp-fallback", "")) };
if (!packOnly && !relays.p.length && !relays.f.length) {
  console.error("Usage: npm run singlefile -- --wisp wss://relay.example.com/ [--api https://shadow.example.com] [--external <pack url> | --pack | --cdn <jsDelivr folder>]");
  fail("needs at least one relay (--wisp)");
}
let api = opt("api", process.env.SHADOW_SINGLEFILE_API ?? "") || "";
if (api) {
  try {
    api = new URL(api).origin;
  } catch {
    fail(`--api "${api}" is not an https origin`);
  }
}
let games = opt("games", "") || (api ? `${api}/books/files/` : "");
if (games && !games.endsWith("/")) games += "/";
const formats = (opt("format", "svg,html") || "svg,html").split(",").map((s) => s.trim().toLowerCase());
for (const f of formats) if (!["svg", "html"].includes(f)) fail(`--format: "${f}" isn't svg or html`);
const name = opt("name", "") || word();
if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) fail("--name: letters, digits, - and _ only");
const outRoot = resolve(root, opt("out", join("dist", "singlefile")));
const seed = opt("seed", "") || hex(16);
const count = Number(opt("count", "1"));
if (!Number.isInteger(count) || count < 1 || count > 100) fail("--count needs a whole number from 1 to 100");
let cdnFolder = null;
if (cdn) {
  try {
    const u = new URL(cdn);
    if (u.protocol !== "https:" && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) throw 0; // http only for local testing
    cdnFolder = u.href.endsWith("/") ? u.href : u.href.replace(/[^/]*$/, "");
  } catch {
    fail("--cdn needs the https:// address of the folder you will upload to, e.g. https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/app/");
  }
}
if ([external, packOnly, cdn].filter(Boolean).length > 1) fail("--external, --pack and --cdn are separate builds: pick one");

// Words that give a file away to a filter that reads it. The payload is encrypted, so this checks
// the wrappers, the loader and anything we might have left in clear.
const GIVEAWAYS = /scramjet|wisp|shadow|unblock|proxy(?!\()|epoxy|libcurl/i; // not JS's own Proxy()

// ---------------------------------------------------------------- the external pack's key
// The same key every time, so the small files already handed out keep reading new packs.
const keyFile = join(root, "data", "singlefile.key");
function packKey() {
  if (process.env.SHADOW_SINGLEFILE_KEY) return Buffer.from(process.env.SHADOW_SINGLEFILE_KEY, "hex");
  if (existsSync(keyFile)) return Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex");
  mkdirSync(dirname(keyFile), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(keyFile, key.toString("hex") + "\n", { mode: 0o600 });
  console.log(`[singlefile] new pack key in ${relative(root, keyFile)}: keep it, every external file is built with it`);
  return key;
}

// ---------------------------------------------------------------- the site
if (!isBuilt()) {
  console.log("[singlefile] public/dist is missing or out of date, building it...");
  await buildDist({ quiet: true });
}
const { runtime } = runtimeFiles(publicDir);
const reserved = new Set(readdirSync(publicDir));
console.log("[singlefile] building the site with a fresh obfuscation seed...");
const shell = __testing.prepareShell(publicDir, runtime);
const site = __testing.referenceSite(seed, shell, reserved);
const cloak = resolveCloak(process.env.SHADOW_CLOAK, seed);

const typeOf = (path) => {
  const ext = posix.extname(path).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".mjs": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json",
      ".webmanifest": "application/manifest+json",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".gif": "image/gif",
      ".webp": "image/webp",
      ".ico": "image/x-icon",
      ".wasm": "application/wasm",
      ".ttf": "font/ttf",
      ".otf": "font/otf",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
      ".txt": "text/plain; charset=utf-8",
      ".mp3": "audio/mpeg",
      ".mp4": "video/mp4",
    }[ext] ?? "application/octet-stream"
  );
};

const files = new Map(); // virtual path -> { type, data }
for (const [path, asset] of site.served) files.set(path, { type: typeOf(path), data: gunzipSync(asset.gzip) });
const swPath = [...site.served].find(([path, asset]) => asset.worker && path !== "/sw.js")?.[0];
if (!swPath) fail("the obfuscated site has no service worker; obfuscation.mjs changed shape");

// Everything else in public/: images, icons, JSON, the manifest. Not dist/ (runtime, at seeded
// paths above) or the game files (from --games).
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
for (const file of walk(publicDir)) {
  const path = "/" + relative(publicDir, file).split(sep).join("/");
  if (files.has(path) || /^\/(dist|books\/files)\//.test(path) || /\.(html|css|m?js)$/.test(path)) continue;
  files.set(path, { type: typeOf(path), data: readFileSync(file) });
}
// What the server answers at /books/data: the game list, raw deflate.
files.set("/books/data", { type: "application/octet-stream", data: deflateRawSync(readFileSync(join(publicDir, "books", "learningcourses.json"))) });

if (flag("lite")) {
  const { default: sharp } = await import("sharp").catch(() => fail("--lite needs sharp (npm install)"));
  let before = 0,
    after = 0;
  for (const [path, file] of files) {
    if (!/^image\/(png|jpeg)$/.test(file.type) || file.data.length < 48 * 1024) continue;
    before += file.data.length;
    try {
      const small = await sharp(file.data).resize({ width: 1280, withoutEnlargement: true }).webp({ quality: 55, effort: 5 }).toBuffer();
      if (small.length < file.data.length) files.set(path, { type: "image/webp", data: small });
    } catch {}
    after += files.get(path).data.length;
  }
  console.log(`[singlefile] --lite: large images ${(before / 1048576).toFixed(1)} MB -> ${(after / 1048576).toFixed(1)} MB`);
}

// ---------------------------------------------------------------- one root for any folder
// Every absolute path into the site is written with a placeholder for the root, which the loader
// swaps for the folder it runs in ("" at the host's root). A path counts when it starts with one
// of the site's own top-level names, right after a quote, bracket, = , : or space.
// The external build's small file and its packs are built apart, so they derive it from the shared key.
const P =
  external || packOnly
    ? "/_q" + createHmac("sha256", packKey()).update("root").digest("hex").slice(0, 9)
    : "/_q" + randomBytes(5).toString("hex").slice(0, 9);
const tops = new Set(["v1", "csrf-token", "books", "sw.js", site.config.prefix.slice(1, -1)]);
for (const path of files.keys()) tops.add(path.split("/")[1]);
tops.delete("");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rootRef = new RegExp(`(^|["'\`(=,:\\s])\\/(${[...tops].map(escapeRe).join("|")})(?=[/"'\`?#)\\s,]|$)`, "gm");
const rootLink = /(\s(?:href|src|action|formaction)\s*=\s*)(["'])\/(\?[^"']*)?\2/gi;
const TEXT = /^text\/|javascript|json|xml|manifest/;
let rebased = 0;
for (const [path, file] of files) {
  if (!TEXT.test(file.type)) continue;
  let text = file.data.toString("utf8");
  if (text.includes(P)) fail(`${path} already contains the placeholder`);
  text = text.replace(rootRef, (m, lead, seg) => (rebased++, `${lead}${P}/${seg}`));
  if (file.type.startsWith("text/html")) text = text.replace(rootLink, (m, attr, q, query = "") => `${attr}${q}${P}/${query}${q}`);
  file.data = Buffer.from(text);
}
console.log(`[singlefile] ${files.size} files, ${rebased} root paths made folder-relative`);

// ---------------------------------------------------------------- what the loader needs
const swText = files.get(swPath).data.toString("utf8");
const imports = [...swText.matchAll(/importScripts\((["'`])([^"'`]+)\1\)/g)].map((m) => m[2].split(P).join(""));
if (imports.length < 3) fail(`found ${imports.length} importScripts() in the service worker; expected Shadow's four`);
for (const path of imports) if (!files.has(path)) fail(`the service worker imports ${path}, which isn't in the site`);

const minify = async (code, options = {}) => (await transform(code, { minify: true, target: "es2022", charset: "utf8", ...options })).code.trim();
// A bare function expression has no effect, so minifying it alone gives nothing: assign it, then strip that.
const headFn = (await minify("self.__h=" + readFileSync(join(srcDir, "head.js"), "utf8").replace(/^\s*\/\/.*\n/gm, "")))
  .replace(/^self\.__h=/, "")
  .replace(/;$/, "");
if (!/^\(?\w+\)?=>/.test(headFn)) fail("could not minify src/singlefile/head.js");

const meta = {
  s: swPath,
  i: imports,
  h: headFn,
  w: [...relays.p, ...relays.f],
  a: api,
  g: games,
  local: {
    "/v1/api/config": { prefix: P + site.config.prefix, codecKey: site.config.codecKey },
    "/v1/api/egress": { timezone: process.env.SHADOW_EGRESS_TZ || "America/Chicago", language: process.env.SHADOW_EGRESS_LANG || "en-US" },
    "/v1/api/version": version,
    "/v1/api/account/enabled": { enabled: false },
    "/v1/api/account/ads": { showAds: true },
    "/v1/api/relay-h3": {},
    ...(api ? {} : { "/v1/api/broken-sites": {} }),
  },
};
files.set("/__sf", { type: "application/json", data: Buffer.from(JSON.stringify(meta)) });

// ---------------------------------------------------------------- the pack
// [u32 LE index length][index JSON: [path, type, offset, size]][bodies], each body once.
function pack() {
  const bodies = [];
  const at = new Map();
  let offset = 0;
  const index = [];
  for (const [path, file] of files) {
    const h = createHash("sha256").update(file.data).digest("hex");
    if (!at.has(h)) {
      at.set(h, [offset, file.data.length]);
      bodies.push(file.data);
      offset += file.data.length;
    }
    index.push([path, file.type, ...at.get(h)]);
  }
  const head = Buffer.from(JSON.stringify(index));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  return gzipSync(Buffer.concat([size, head, ...bodies]), { level: 9 });
}
const encrypt = (data, key) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
};

// base91 (basE91): 23% bigger than the bytes instead of base64's 33%. No < > & so it can sit in
// XML text as it is.
const BASE91 = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  .filter((c) => !"<>&".includes(c))
  .join("");
function encode91(bytes) {
  let out = "";
  let queue = 0,
    bits = 0;
  for (const byte of bytes) {
    queue |= byte << bits;
    bits += 8;
    if (bits > 13) {
      let value = queue & 8191;
      const width = value > 88 ? 13 : 14;
      if (width === 14) value = queue & 16383;
      queue >>>= width;
      bits -= width;
      out += BASE91[value % 91] + BASE91[Math.floor(value / 91)];
    }
  }
  if (bits) {
    out += BASE91[queue % 91];
    if (bits > 7 || queue > 90) out += BASE91[Math.floor(queue / 91)];
  }
  return out;
}
// Random text spells words now and then. Break any giveaway (and "]]>") with a line break, which
// the decoder skips, and wrap the rest so no line is megabytes long.
function breakUp(text) {
  const lines = [];
  for (let i = 0; i < text.length; i += 4096) lines.push(text.slice(i, i + 4096));
  return lines
    .join("\n")
    .replace(new RegExp(`${GIVEAWAYS.source}|\\]\\]>`, "gi"), (m) => m.slice(0, 2) + "\n" + m.slice(2));
}
const mask = (bytes) => {
  const m = randomBytes(Math.max(16, Math.min(64, bytes.length)));
  return [Buffer.from(bytes.map((b, i) => b ^ m[i % m.length])).toString("base64"), m.toString("base64")];
};

// ---------------------------------------------------------------- the loader and boot
async function obfuscate(code) {
  let JavaScriptObfuscator;
  try {
    ({ default: JavaScriptObfuscator } = await import("javascript-obfuscator"));
  } catch {
    console.warn("[singlefile] javascript-obfuscator isn't installed: the loader is only minified");
    return code;
  }
  return JavaScriptObfuscator.obfuscate(code, {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.4,
    identifierNamesGenerator: "mangled-shuffled",
    renameGlobals: false,
    selfDefending: false,
    splitStrings: true,
    splitStringsChunkLength: 4,
    stringArray: true,
    stringArrayEncoding: ["base64"],
    stringArrayThreshold: 1,
    transformObjectKeys: true,
    unicodeEscapeSequence: false,
    seed: randomInt(1 << 30),
  }).getObfuscatedCode();
}

async function makeLoader(cacheName, channel, entries) {
  const constants = { c: cacheName, p: P, b: channel, e: entries };
  const source = readFileSync(join(srcDir, "loader.js"), "utf8").replace("const K = __SF_CONST__;", () => `const K = ${JSON.stringify(constants)};`);
  const code = await obfuscate(await minify(source));
  const file = `${word()}-${createHash("sha256").update(code).digest("hex").slice(0, 6)}.js`;
  return { file, code };
}

const ids = () => {
  const taken = new Set();
  const one = () => {
    let id;
    do id = String.fromCharCode(97 + randomInt(26)) + randomBytes(3).toString("hex");
    while (taken.has(id));
    taken.add(id);
    return id;
  };
  return { f: one(), m: one(), p: one(), t: one() };
};

async function makeBoot({ cacheName, loaderFile, key, idSet, externalCode = "", externalConfig = null, postKey = "t" + hex(3) }) {
  const boot = {
    a: BASE91,
    c: cacheName,
    p: P,
    l: loaderFile,
    k: mask(key),
    w: mask(Buffer.from(JSON.stringify(relays))),
    r: "r" + randomBytes(3).toString("hex"),
    ids: idSet,
    x: externalConfig,
    t: postKey, // the key of the title/icon message a launcher frame around it listens for
  };
  const source = readFileSync(join(srcDir, "boot.js"), "utf8")
    .replace("const B = __SF_BOOT__;", () => `const B = ${JSON.stringify(boot)};`)
    .replace(/^\s*__SF_EXTERNAL__\s*$/m, () => externalCode);
  return obfuscate(await minify(source));
}

// ---------------------------------------------------------------- the files around it
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cdata = (s) => `<![CDATA[${s.split("]]>").join("]]]]><![CDATA[>")}]]>`;
const FRAME_ALLOW = "fullscreen; autoplay; clipboard-read; clipboard-write; microphone; camera; encrypted-media; gamepad; display-capture";
const FILL = "position:fixed;top:0;left:0;width:100%;height:100%;border:0;margin:0";
const title = cloak?.title ?? "Loading";
const icon = (() => {
  const href = cloak?.favicon;
  if (!href) return null;
  if (/^(data|https?):/.test(href)) return href;
  const file = files.get(href.replace(/^\//, "/").split(P).join(""));
  return file ? `data:${file.type};base64,${file.data.toString("base64")}` : null;
})();
const iconLink = icon ? `<link rel="icon"${icon.startsWith("data:image/svg+xml") ? ' type="image/svg+xml"' : ""} href="${xml(icon)}"/>` : "";

function body({ idSet, payload, boot, transportPayload = "" }, html = false) {
  // XML needs the script in CDATA; HTML reads CDATA as script text, so it gets the script as it is.
  if (html && /<\/script/i.test(boot)) fail("the boot script contains </script");
  return `<body xmlns="http://www.w3.org/1999/xhtml" style="margin:0;background:#101014;color:#ccc;font:14px system-ui,sans-serif">
<iframe id="${idSet.f}" allow="${FRAME_ALLOW}" allowfullscreen="true" style="${FILL}"></iframe>
<div id="${idSet.m}" style="position:fixed;top:0;left:0;right:0;padding:16px;display:none"></div>
<pre id="${idSet.p}" style="display:none">${payload}</pre>${transportPayload ? `\n<pre id="${idSet.t}" style="display:none">${transportPayload}</pre>` : ""}
<script>${html ? boot : cdata(boot)}</script>
</body>`;
}
const svgFile = (parts) => `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${iconLink ? `\n<head xmlns="http://www.w3.org/1999/xhtml">${iconLink}</head>` : ""}
<title>${xml(title)}</title>
<foreignObject x="0" y="0" width="100%" height="100%">
${body(parts)}
</foreignObject>
</svg>
`;
const htmlFile = (parts) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${xml(title)}</title>${iconLink}</head>
${body(parts, true).replace(' xmlns="http://www.w3.org/1999/xhtml"', "")}
</html>
`;

function checkLeaks(outFiles, extraHosts = []) {
  const hosts = [...[...relays.p, ...relays.f, api, games].filter(Boolean).map((u) => new URL(u).host), ...extraHosts];
  for (const [file, text] of outFiles) {
    for (const host of hosts) if (text.includes(host)) fail(`${file}: the address ${host} is readable`);
    const runs = text.match(/[\x20-\x7e]{4,}/g) ?? [];
    const hit = runs.find((run) => GIVEAWAYS.test(run) && !run.startsWith("http://www.w3.org/"));
    if (hit) fail(`${file}: readable giveaway word "${hit.match(GIVEAWAYS)[0]}" in "${hit.slice(Math.max(0, hit.search(GIVEAWAYS) - 40), hit.search(GIVEAWAYS) + 40)}"`);
  }
}

const write = (dir, outFiles) => {
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of outFiles) writeFileSync(join(dir, file), text);
};
const mb = (n) => (n / 1048576).toFixed(1) + " MB";

// ---------------------------------------------------------------- builds
async function embedded(dir, { fmts = formats, postKey } = {}) {
  const cacheName = "sf" + hex(5);
  const channel = "c" + hex(4);
  const key = randomBytes(32);
  const idSet = ids();
  const entries = fmts.map((f) => `${name}.${f}`);
  const loader = await makeLoader(cacheName, channel, entries);
  const boot = await makeBoot({ cacheName, loaderFile: loader.file, key, idSet, postKey });
  const payload = breakUp(encode91(encrypt(pack(), key)));
  const out = [[loader.file, loader.code]];
  for (const f of fmts) out.push([`${name}.${f}`, (f === "svg" ? svgFile : htmlFile)({ idSet, payload, boot })]);
  checkLeaks(out);
  rmSync(dir, { recursive: true, force: true });
  write(dir, out);
  return { out, loader, idSet };
}

// The relay transport, for the external build to download with: its script with the wasm taken out
// of its base64 string, then the wasm bytes. [u32 LE script length][script][wasm], gzipped.
const WASM_SLOT = "__SF_WASM__";
function packTransport() {
  const source = readFileSync(join(root, "node_modules", "@mercuryworkshop", "epoxy-transport", "dist", "index.mjs"), "utf8");
  const runs = source.match(/[A-Za-z0-9+/]{100000,}={0,2}/g) ?? [];
  if (runs.length !== 1 || source.includes(WASM_SLOT)) fail("the transport changed shape: expected exactly one embedded wasm string");
  const wasm = Buffer.from(runs[0], "base64");
  if (wasm.toString("base64") !== runs[0]) fail("the transport's wasm string can't be rebuilt exactly");
  const script = Buffer.from(source.replace(runs[0], WASM_SLOT));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(script.length);
  return gzipSync(Buffer.concat([size, script, wasm]), { level: 9 });
}

async function externalBuild() {
  let packUrl;
  try {
    packUrl = new URL(external);
    if (!/^https?:$/.test(packUrl.protocol)) throw 0;
  } catch {
    fail("--external needs the pack's address, e.g. https://shadow.example.com/v1/api/sf/pack");
  }
  const key = packKey();
  const cacheName = "sf" + hex(5);
  const channel = "c" + hex(4);
  const idSet = ids();
  const entries = formats.map((f) => `${name}.${f}`);
  const loader = await makeLoader(cacheName, channel, entries);
  const externalCode = readFileSync(join(srcDir, "external.js"), "utf8");
  const boot = await makeBoot({
    cacheName,
    loaderFile: loader.file,
    key,
    idSet,
    externalCode,
    externalConfig: [...mask(Buffer.from(JSON.stringify({ u: packUrl.href, a: api || packUrl.origin }))), WASM_SLOT],
  });
  const transportPayload = breakUp(encode91(encrypt(packTransport(), key)));
  const out = [[loader.file, loader.code]];
  for (const f of formats) out.push([`${name}.${f}`, (f === "svg" ? svgFile : htmlFile)({ idSet, payload: "", transportPayload, boot })]);
  checkLeaks(out, [packUrl.host]);
  const dir = join(outRoot, name);
  rmSync(dir, { recursive: true, force: true });
  write(dir, out);
  console.log(`\n[singlefile] wrote the external build to ${dir}/:`);
  for (const [file, text] of out) console.log(`  ${file}  ${mb(Buffer.byteLength(text))}`);
  console.log(`\nOn first use it downloads ${packUrl.href} through a relay, and checks it for updates every 6 hours.`);
  console.log("Build that pack with --pack on the server (same data/singlefile.key, or SHADOW_SINGLEFILE_KEY); rebuild it to ship an update.");
}

// jsDelivr: the site goes up as an .svg (jsDelivr serves .html as plain text) with its loader and a
// pointer script, and the launchers, for any other host, frame it from there. The pointer's name,
// the launchers' callback and message key come from the folder, so launchers handed out before keep
// working when a rebuilt site is uploaded to the same folder.
async function cdnBuild() {
  const h = createHmac("sha256", "sf-cdn").update(cdnFolder).digest();
  const pointer = `${WORDS[h[0] % WORDS.length]}-${h.subarray(1, 4).toString("hex")}.js`;
  const callback = "_" + h.subarray(4, 8).toString("hex");
  const postKey = "t" + h.subarray(8, 11).toString("hex");
  const cdnHost = new URL(cdnFolder).host;
  const upload = join(outRoot, name, "upload");
  const { out, loader } = await embedded(upload, { fmts: ["svg"], postKey });
  writeFileSync(join(upload, pointer), `self.${callback}&&self.${callback}(${JSON.stringify(name + ".svg")});\n`);

  const launchers = join(outRoot, name, "launchers");
  rmSync(launchers, { recursive: true, force: true });
  const names = new Set();
  const written = [];
  for (let i = 0; i < count; i++) {
    let launcher;
    do launcher = word() + (count > 1 ? "-" + hex(2) : "");
    while (names.has(launcher));
    names.add(launcher);
    const idSet = ids();
    const constants = { f: idSet.f, m: idSet.m, u: mask(Buffer.from(cdnFolder)), s: pointer, k: callback, t: postKey };
    const source = readFileSync(join(srcDir, "launcher.js"), "utf8").replace("const L = __SF_LAUNCH__;", () => `const L = ${JSON.stringify(constants)};`);
    const code = await obfuscate(await minify(source));
    const files = formats.map((f) => [`${launcher}.${f}`, (f === "svg" ? svgFile : htmlFile)({ idSet, payload: "", boot: code })]);
    checkLeaks(files, [cdnHost]);
    write(launchers, files);
    written.push(...files.map(([file]) => file));
  }
  console.log(`\n[singlefile] 1. upload everything in ${upload}/ to ${cdnFolder}`);
  for (const [file, text] of [...out, [pointer, ""]]) console.log(`     ${file}${text ? "  " + mb(Buffer.byteLength(text)) : "  (pointer)"}`);
  console.log(`   2. put the launchers anywhere (${launchers}/):`);
  for (const file of written) console.log(`     ${file}`);
  console.log("   A rebuild with the same --cdn folder only needs step 1: the launchers follow the pointer.");
  if (Buffer.byteLength(out.at(-1)[1]) > 20 * 1048576) console.log("Warning: the .svg is over 20 MB, which jsDelivr refuses: try --lite.");
}

if (packOnly) {
  const dir = join(outRoot, "pack");
  mkdirSync(dir, { recursive: true });
  const data = encrypt(pack(), packKey());
  writeFileSync(join(dir, "pack.bin"), data);
  writeFileSync(join(dir, "pack.etag"), `"${createHash("sha256").update(data).digest("hex").slice(0, 32)}"\n`);
  console.log(`[singlefile] wrote ${relative(root, join(dir, "pack.bin"))} (${mb(data.length)})`);
  console.log("Shadow serves it at SHADOW_SINGLEFILE_PACK_PATH (default /v1/api/sf/pack) once it exists; restart not needed.");
} else if (external) {
  await externalBuild();
} else if (cdn) {
  await cdnBuild();
} else {
  const dir = join(outRoot, name);
  const { out, loader } = await embedded(dir);
  console.log(`\n[singlefile] wrote to ${relative(root, dir)}/:`);
  for (const [file, text] of out) console.log(`  ${file}  ${mb(Buffer.byteLength(text))}`);
  console.log(`\nUpload ${formats.map((f) => `${name}.${f}`).join(" / ")} and ${loader.file} into the same folder, at the root or anywhere below it.`);
  console.log(`Relays: ${meta.w.length} (masked). API: ${api || "none (search suggestions, favicons, store and sync are off)"}.`);
  if (Buffer.byteLength(out.at(-1)[1]) > 20 * 1048576) console.log("Warning: over 20 MB; jsDelivr and some hosts refuse files that large (try --lite).");
}
