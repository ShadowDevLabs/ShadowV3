// Anti-fingerprinting for Shadow's own pages, wired up in index.js by installObfuscation().
// Everything derives from one seed (SHADOW_UI_SEED, random per start if unset).
//
//   1. DOM renaming: ids/classes get random names; CSS/JS is minified onto random paths.
//   2. Cloak (SHADOW_CLOAK): title, meta, favicon and language mimic another site.
//   3. Proxy URLs: /v1/api/config hands out a per-deploy codec key and prefix (see tabs.js).
//   4. Font cipher (fontcipher.mjs, uistrings.mjs): page text and the UI strings in its scripts are stored as
//      Coptic letters that seeded fonts draw as real ones, all at build time.
//
// SHADOW_DOMAINS gives each domain its own seed. SHADOW_OBFUSCATE=off disables it all. This is evasion, not security.
import crypto from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { gunzipSync, gzip, gzipSync } from "node:zlib";
import { transformSync } from "esbuild";
import { cipherTable, createFontCipher } from "./fontcipher.mjs";
import { patchRuntime } from "./runtime-patches.mjs";
import { stompLayout } from "./stomp.mjs";
import { nativeBridgeReady } from "./native-bridge.mjs";
import { markHtmlScripts, markUiStrings, marked } from "./uistrings.mjs";
import { ops } from "./ops.mjs";

// The decoy (shadow-ops, installed into ./ops/ by scripts/ops-install.mjs). With it, shell pages answer
// with a study-guide page unless asked with X-Requested-With (its own loader and the service worker ask)
// and, with the page pass on, a pass cookie. Without it, shell pages are served directly.
const minify = (code) => transformSync(code, { minify: true, legalComments: "none" }).code.trim();
const { decoy: DECOY = null, studyText: STUDY_TEXT = "", domCover: DOM_COVER = "", notFound: DECOY_404 = null } = ops?.loadDecoy({ minify }) ?? {};
const DECOY_HEADER = "X-Requested-With";
// The 404 for anyone who may not see Shadow yet: the decoy site's own (shadow-ops' not-found.html). A
// shadow-ops from before it existed gets a bare page that names nobody, never Shadow's.
const NOT_FOUND = DECOY && (DECOY_404 ?? Buffer.from("<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>404 Not Found</title></head><body><h1>Not Found</h1><p>The requested URL was not found on this server.</p></body></html>\n"));
if (DECOY && !DECOY_404) console.warn("[obfuscation] the installed shadow-ops has no decoy 404 page: pull shadow-ops and run npm run ops");
// STUDY_TEXT: plain study text added to every shell page after the font cipher, so it stays readable.
// DOM_COVER: runs before the page's other scripts, so in-page reads of the whole document return the decoy.
const withStudyText = (html) => {
  if (!DECOY) return html;
  const end = html.lastIndexOf("</body>");
  html = end < 0 ? html : html.slice(0, end) + STUDY_TEXT + html.slice(end);
  // First <script> or, failing that, </head>: the cover must run before the page's own scripts.
  return html.replace(/<script|<\/head>/i, (m) => DOM_COVER + m);
};

// Placeholders: replace with the sites you want the shell to pass as.
// The decoy's own title, description and icon, read from decoy.html so the two can't drift apart.
const decoyHead = (re) => DECOY?.toString().match(re)?.[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
export const CLOAK_PRESETS = {
  off: null,
  // The default: the tab keeps the decoy's title and icon after the swap, so it never changes.
  // Without the decoy installed there is no lesson preset, and the default falls through to random.
  lesson: DECOY && { title: decoyHead(/<title>([^<]*)<\/title>/), description: decoyHead(/<meta name="description" content="([^"]*)"/),
    siteName: decoyHead(/<meta property="og:site_name" content="([^"]*)"/), url: "", favicon: decoyHead(/<link rel="icon" href="([^"]*)"/), lang: "en" },
  ixl: { title: "IXL | Math, Language Arts, Science, Social Studies, and Spanish",
    description: "IXL is the world's most popular subscription-based learning site for K-12.",
    siteName: "IXL Learning", url: "https://www.ixl.com", favicon: "https://www.ixl.com/favicon.ico", lang: "en" },
  classroom: { title: "Classes", description: "Sign in to continue to Google Classroom.",
    siteName: "Google Classroom", url: "https://classroom.google.com", favicon: "/assets/imgs/icons/cloaks/Classroom.svg", lang: "en" },
  khan: { title: "Dashboard | Khan Academy",
    description: "Learn for free about math, art, computer programming, economics, and more.",
    siteName: "Khan Academy", url: "https://www.khanacademy.org", favicon: "/assets/imgs/icons/cloaks/Khan Academy.ico", lang: "en" },
  canvas: { title: "Dashboard", description: "Canvas by Instructure.",
    siteName: "Canvas", url: "https://canvas.instructure.com", favicon: "/assets/imgs/icons/cloaks/Canvas.ico", lang: "en" },
  drive: { title: "My Drive · Google Drive", description: "Sign in to continue to Google Drive.",
    siteName: "Google Drive", url: "https://drive.google.com", favicon: "/assets/imgs/icons/cloaks/Google Drive.png", lang: "en" },
};

const ALPHA = "abcdefghijklmnopqrstuvwxyz";
const ALNUM = ALPHA + "0123456789";
/** A name that starts with a letter, read off hash bytes. */
const word = (bytes, length) => {
  let out = ALPHA[bytes[0] % 26];
  for (let i = 1; out.length < length; i++) out += ALNUM[bytes[i] % 36];
  return out;
};
const derive = (seed, label) => crypto.createHmac("sha256", seed).update(label).digest();

/** SHADOW_CLOAK: a preset name ("lesson", the decoy's own title, is the default), "random" (seeded) or "off". Unknown names count as random. */
export function resolveCloak(choice, seed) {
  choice = (choice ?? "lesson").toLowerCase();
  if (choice === "off") return null;
  if (Object.hasOwn(CLOAK_PRESETS, choice) && CLOAK_PRESETS[choice]) return CLOAK_PRESETS[choice];
  const names = Object.keys(CLOAK_PRESETS).filter((name) => CLOAK_PRESETS[name]);
  return CLOAK_PRESETS[names[derive(seed, "cloak")[0] % names.length]];
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * Replaces the CLOAK block and <html lang>. The markers never reach the browser.
 */
export function applyCloak(html, cloak) {
  const markers = /[ \t]*<!--CLOAK:START-->\n?([\s\S]*?)[ \t]*<!--CLOAK:END-->\n?/;
  if (!cloak) return html.replace(markers, (m, original) => original);
  const block = `  <title>${escapeHtml(cloak.title)}</title>
  <meta name="description" content="${escapeHtml(cloak.description)}" />
  <meta property="og:title" content="${escapeHtml(cloak.title)}" />
  <meta property="og:description" content="${escapeHtml(cloak.description)}" />
  <meta property="og:type" content="website" />
  <link rel="icon" href="${escapeHtml(cloak.favicon)}" />
`;
  return html
    .replace(markers, () => block)
    .replace(/<html lang="[^"]*"/, () => `<html lang="${escapeHtml(cloak.lang ?? "en")}"`);
}

/** The proxy prefix and codec key the page builds its codec from (served at /v1/api/config). */
export function proxyConfig(seed, reserved = new Set()) {
  let prefix;
  for (let n = 0; !prefix || reserved.has(prefix); n++) prefix = word(derive(seed, `prefix${n}`), 6);
  // One XOR amount (0-7) per character: keeps proxied URLs short and mostly printable.
  const codecKey = [...derive(seed, "codec").subarray(0, 11)].map((b) => b % 8).join("");
  return { prefix: `/${prefix}/`, codecKey };
}

// ---------------------------------------------------------------------------
// Shell DOM renaming. Every id and class the shell uses gets a random name, the same in every file.
// A name is only renamed where it's certainly a DOM name:
//   CSS   .name / #name in selectors
//   HTML  id, class, for, aria-* references, href="#name", inline <style>/<script>/on*
//   JS    literals passed to getElementById, classList.*, querySelector*, closest, matches,
//         .className, `class:` keys, selector literals, and class=/id= in markup strings
// If a name also appears as plain data (other JS literals, value=/data-*, JSON, concatenated
// fragments), it keeps its original name everywhere so nothing breaks.

const IDENT = /^-?[A-Za-z_][\w-]*$/;
const skipDirectories = new Set(["/dist", "/books/files", "/assets/imgs"]);
const externalName = /^fa(?:-|$)/; // Font Awesome: styled by a stylesheet we don't serve

function readUiSources(directory, urlPath, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const url = `${urlPath}/${entry.name}`;
    const file = join(directory, entry.name);
    if (entry.isDirectory() && !skipDirectories.has(url)) readUiSources(file, url, files);
    else if (entry.isFile() && /\.(?:html|css|m?js|json)$/.test(url)) files.set(url, readFileSync(file, "utf8"));
  }
}

const swapList = (list, swap) => list.replace(/[^\s]+/g, (n) => (IDENT.test(n) ? swap(n) : n));
const swapSelector = (sel, swap) => sel.replace(/([.#])(-?[A-Za-z_][\w-]*)/g, (m, sigil, n) => sigil + swap(n));

function rewriteCss(text, swap) {
  // A selector is the text before a "{", back to the previous "{", "}" or ";".
  return text.replace(/(^|[{};])([^{};]*)(?=\{)/g, (m, lead, prelude) =>
    lead + (prelude.trimStart().startsWith("@") ? prelude : swapSelector(prelude, swap)));
}

const markupAttr = /(\s)(id|class|for|aria-(?:controls|labelledby|describedby|owns|activedescendant)|href|xlink:href)=(["'])([^"'<>]*)/gi;
function rewriteMarkupAttrs(text, swap) {
  return text.replace(markupAttr, (m, space, attr, quote, value) => {
    const name = attr.toLowerCase();
    if (name.endsWith("href")) return value.startsWith("#") ? `${space}${attr}=${quote}${swapSelector(value, swap)}` : m;
    return `${space}${attr}=${quote}${swapList(value, swap)}`;
  });
}

function rewriteHtml(text, swap, keep) {
  if (keep) for (const m of text.matchAll(/\s(?:value|data-[\w-]+)=["']([^"']*)["']/g)) keep.add(m[1].trim());
  return rewriteMarkupAttrs(text, swap)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, a, body, c) => a + rewriteCss(body, swap) + c)
    .replace(/(<script\b(?![^>]*\bsrc=)[^>]*>)([\s\S]*?)(<\/script>)/gi, (m, a, body, c) => a + rewriteJs(body, swap, keep) + c)
    .replace(/(\son\w+=)(?:"([^"]*)"|'([^']*)')/gi, (m, a, dq, sq) =>
      dq !== undefined ? `${a}"${rewriteJs(dq, swap, keep)}"` : `${a}'${rewriteJs(sq, swap, keep)}'`);
}

/** [start, end) of every string literal and template-literal chunk in a script. */
function stringSpans(src) {
  const spans = [], templates = [];
  let depth = 0, last = "", i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2); if (i < 0) break; i += 2; continue; }
    if (c === '"' || c === "'") {
      const start = ++i;
      while (i < src.length && src[i] !== c && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
      spans.push([start, i++]);
      last = c;
      continue;
    }
    if (c === "`" || (c === "}" && templates.at(-1) === depth)) {
      if (c === "}") templates.pop();
      const start = ++i;
      while (i < src.length && src[i] !== "`" && !(src[i] === "$" && src[i + 1] === "{")) i += src[i] === "\\" ? 2 : 1;
      spans.push([start, i]);
      if (src[i] === "$") { templates.push(depth); i += 2; last = "{"; } else { i++; last = "`"; }
      continue;
    }
    const regexAllowed = last === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) ||
      /\b(?:return|typeof|case|do|else|in|of|void|yield|await)$/.test(src.slice(Math.max(0, i - 7), i).trimEnd());
    if (c === "/" && regexAllowed) {
      let inClass = false;
      for (i++; i < src.length && src[i] !== "\n" && (inClass || src[i] !== "/"); i++) {
        if (src[i] === "\\") i++;
        else if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
      }
      i++;
      last = ")";
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return spans;
}

const listContext = /(?:getElementById|classList\.(?:add|remove|toggle|contains|replace))\(\s*(?:(["'`])[\w\s-]*\1\s*,\s*)*$|(?:\.className\s*[+]?=|\bclass(?:Name)?["']?\s*:)\s*$|setAttribute\(\s*(["'])(?:id|class)\2\s*,\s*$/;
const selectorContext = /(?:querySelector(?:All)?|closest|matches)\(\s*$/;
// "sel { prop: value; … }": CSS built in a script (style.textContent = `…`).
const cssRule = /[.#][A-Za-z_-][^{};]*\{\s*(?:[\w-]+\s*:[^{};]+;?\s*)+\}/;

// Literals that are certainly not DOM names: event names, style values, storage and settings keys,
// attribute names, switch labels, plain comparisons, and form/dialog field metadata. They never
// stop a DOM name from being renamed (and are never renamed themselves).
const dataContext = new RegExp([
  String.raw`(?:add|remove)EventListener\(\s*$`,
  String.raw`Event\)?\(\s*$`, // new Event("x"), new MessageEvent("message"), new (CloseEvent||Event)("close")
  String.raw`\.style(?:\.[\w$]+)?\s*=\s*$`,
  String.raw`\.(?:visibility|display|cursor|position|overflow)\s*=\s*$`,
  String.raw`setProperty\(\s*$`,
  String.raw`readyState\s*[!=]==?\s*$`,
  String.raw`\b(?:get|set|remove|default)\(\s*$`, // settings.get("tab"), helper.set(…)
  String.raw`(?:get|set|remove)Item\(\s*$`,
  String.raw`(?:get|set|has|remove|toggle)Attribute\(\s*$`,
  String.raw`\bcase\s*$`,
  String.raw`(?<!\.id|\.className|\.id\s|\.className\s)[!=]==?\s*$`,
  String.raw`(?:^|[{,]\s*)(?:name|label|type|role|kind|status|rel|title|key|mode|priority|method|credentials)\s*:\s*$`,
  String.raw`\b(?:postMessage|matchMedia|createElement|createElementNS)\(\s*$`,
].join("|"));
const idComparison = /\.id\s*[!=]==?\s*$/;
// The rest of a className assignment: el.className = "card" + (on ? " active" : "")
const classNameTail = /\.className\s*\+?=[^;,]*$/;

function rewriteJs(src, swap, keep) {
  let out = "", at = 0;
  const weak = keep ? (n) => n : swap; // a bare ".x" literal renames x but isn't proof that x is a DOM name
  // Local getElementById helpers, as minified: `const $=e=>document.getElementById(e)`.
  const aliases = [...src.matchAll(/(?:^|[^\w$.])([\w$]+)=\(?([\w$]+)\)?=>document\.getElementById\(\2\)/g)].map((m) => m[1].replace(/\$/g, "\\$"));
  const aliasCall = aliases.length ? new RegExp(`(?:^|[^\\w$.])(?:${aliases.join("|")})\\(\\s*$`) : null;
  for (const [start, end] of stringSpans(src)) {
    const value = src.slice(start, end);
    const before = src.slice(Math.max(0, start - 81), start - 1);
    let next = value;
    // A comparison inside a className tail (`k==="class"?e.className=v:k==="dataset"?…`) isn't part of it.
    const tail = classNameTail.test(before) && !/[!=]==?\s*$/.test(before);
    if (listContext.test(before) || aliasCall?.test(before) || idComparison.test(before) || tail) next = swapList(value, swap);
    else if (selectorContext.test(before)) next = swapSelector(value, swap);
    else if (cssRule.test(value)) next = rewriteMarkupAttrs(rewriteCss(value, swap), swap); // a stylesheet, maybe inside markup
    else if (/^\s*[.#][A-Za-z_-]/.test(value) && !value.includes("/")) next = swapSelector(value, weak);
    else if (value.includes("<")) next = rewriteMarkupAttrs(value, swap);
    else if (keep && !dataContext.test(before)) {
      // Built names ("tab-" + id, `tab-${id}`): every name with that start or end stays as it is.
      if (/^-[\w-]+$|^[\w-]+-$/.test(value)) keep.add(`fragment:${value}`);
      // A piece of a template literal next to a ${…} is part of a longer text (`${n} tab${s}`), not a name.
      const piece = src[start - 1] === "}" || src[end] === "$";
      const parts = value.trim().split(/\s+/);
      // One word: maybe a DOM name. Several: decided in discoverNames, once all DOM names are
      // known (a class list, or a sentence like "Remove from list" that pins nothing).
      if (!piece && parts.every((p) => IDENT.test(p))) {
        if (parts.length === 1) keep.add(parts[0]);
        else keep.add(`list:${parts.join(" ")}`);
      }
    }
    out += src.slice(at, start) + next;
    at = end;
  }
  return out + src.slice(at);
}

function rewriteUiText(path, text, swap, keep) {
  if (path.endsWith(".css")) return rewriteCss(text, swap);
  if (path.endsWith(".html")) return rewriteHtml(text, swap, keep);
  if (path.endsWith(".json")) {
    // String values only: keys are property names, not anything put in the DOM.
    if (keep) {
      // Consume keys too, so a key's closing quote cannot start a value match.
      for (const match of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?/g)) {
        if (!match[2]) keep.add(JSON.parse(match[1]).trim());
      }
    }
    return text;
  }
  return rewriteJs(text, swap, keep);
}

function randomNames(names, taken, seed) {
  const map = new Map(), used = new Set(taken);
  for (const original of [...names].sort()) {
    for (let attempt = 0; !map.has(original); attempt++) {
      const h = derive(seed, `${original}\0${attempt}`);
      const name = word(h.subarray(1), 5 + (h[0] % 5));
      if (!used.has(name)) { used.add(name); map.set(original, name); }
    }
  }
  return map;
}

/** Finds every DOM name in `sources` (url path -> text) and which are safe to rename. Same for every seed. */
function discoverNames(sources) {
  const found = new Set(), keep = new Set();
  const record = (n) => (found.add(n), n);
  for (const [path, text] of sources) rewriteUiText(path, text, record, keep);
  const fragments = [...keep].filter((k) => k.startsWith("fragment:")).map((k) => k.slice(9));
  // A multi-word literal pins its words only if every one is a DOM name ("card hot"), not prose.
  for (const k of keep) {
    if (!k.startsWith("list:")) continue;
    const words = k.slice(5).split(" ");
    if (words.every((w) => found.has(w))) words.forEach((w) => keep.add(w));
  }
  const renamable = [...found].filter((n) =>
    !keep.has(n) && !externalName.test(n) && !fragments.some((f) => (f.startsWith("-") ? n.endsWith(f) : n.startsWith(f))));
  const hash = crypto.createHash("sha256").update(JSON.stringify([...sources])).digest("hex");
  return { found, renamable, hash };
}

/**
 * Gives the DOM names in `sources` (url path -> text) random names. Returns the name map,
 * each file's random `assetPath`, and a renderer that applies both.
 * `reserved` are top-level names the asset folder can't take; `names` is a precomputed discoverNames(sources).
 */
export function buildUiRewrite(sources, seed, reserved = new Set(), names = discoverNames(sources)) {
  const map = randomNames(names.renamable, names.found, seed);
  const swap = (n) => map.get(n) ?? n;
  // The content hash is in every asset path, so a changed file gets a new URL.
  const build = derive(seed, `build${names.hash}`);
  let assetDir;
  for (let n = 0; !assetDir || reserved.has(assetDir); n++) assetDir = word(derive(seed, `assets${n}`), 5);
  const assetPath = (path) => `/${assetDir}/${word(derive(build, path), 10)}.${path.endsWith(".css") ? "css" : "js"}`;
  const render = (path, text) => rewriteUiText(path, text, swap, null).replace(assetReference, (original, quote, reference) => {
    const url = new URL(reference, new URL(path, "http://shadow.invalid"));
    if (!sources.has(url.pathname)) return original;
    return `${quote}${assetPath(url.pathname)}${url.search}${url.hash}${quote}`;
  });
  return { map, assetPath, assetDir, render };
}

// Shadow's own pages (public/pages/<name>.html) also get a seeded folder and file names; their original
// paths stay served. tabs.js and sw.js get { name: [seeded path, address] } in place of PAGES_MARKER,
// the address being "shadow://<name>" in this seed's cipher: the address bar holds that, and the
// font draws it as the real one.
const PAGES_MARKER = '"__shadow_pages__"';
// cipher-text.js gets this seed's font cipher table, for text only known at runtime.
const CIPHER_MARKER = '"__shadow_cipher__"';
const PAGE_FILE = /^\/pages\/([\w-]+)\.html$/;
// Pages only ever shown inside Shadow's tabs, whose <title> the tab strip draws in the page font.
const framedOnly = (path) => path.startsWith("/pages/");
function seededPages(seed, paths, taken, cipher) {
  let dir;
  for (let n = 0; !dir || taken.has(dir); n++) dir = word(derive(seed, `pages${n}`), 5);
  const pages = {};
  for (const path of paths) {
    const name = PAGE_FILE.exec(path)?.[1];
    if (name) pages[name] = [`/${dir}/${word(derive(seed, `page${name}`), 10)}.html`, cipher.encodeText(`shadow://${name}`)];
  }
  return pages;
}

// Quoted references to the shell's CSS/JS get swapped for their random paths.
const assetReference = /(["'`])((?!\/\/)[\w./%-]+\.(?:css|m?js)(?:\?[^"'\s`#]*)?(?:#[^"'\s`]*)?)\1/g;

/**
 * A marked UI string (uistrings.mjs) as this seed's Coptic. It sits in JS source, so escapes
 * esbuild wrote into it (\u2026, \n) stay as they are.
 */
const cipherRun = (cipher, run) => run.replace(/\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])|[^\\]+/g, (m) => (m[0] === "\\" ? m : cipher.encodeText(m)));

/** Minifies CSS/JS and the inline scripts, styles and comments in HTML. */
export function minifyAsset(path, text) {
  const minify = (code, loader) => {
    try {
      return transformSync(code, { loader, minify: true, legalComments: "none" }).code.trim();
    } catch (e) {
      console.warn(`[obfuscation] left ${path} unminified: ${e.message.split("\n")[0]}`);
      return code;
    }
  };
  if (path.endsWith(".css")) return minify(text, "css");
  if (!path.endsWith(".html")) return minify(text, "js");
  return text
    .replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/gi, (m, open, attrs, body, close) => {
      const type = attrs.match(/\btype=["']?([^"'\s>]+)/i)?.[1];
      const isJs = !type || /^(?:module|text\/javascript)$/i.test(type); // not JSON-LD, templates, …
      return /\bsrc=/i.test(attrs) || !isJs || !body.trim() ? m : open + minify(body, "js") + close;
    })
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, open, body, close) => open + minify(body, "css") + close)
    // The cloak markers stay for applyCloak, which always removes them.
    .replace(/(<script\b[\s\S]*?<\/script>)|<!--(?!\[if|CLOAK:)[\s\S]*?-->\n?/gi, (m, script) => script ?? "");
}

/**
 * SHADOW_DOMAINS: comma-separated domains this server answers for. Each gets its own seed
 * (names, paths, cloak, prefix, codec); subdomains share it. Returns a host -> listed domain
 * lookup (undefined if unlisted), also used for Caddy's on_demand TLS (/v1/api/tls-ask).
 */
export function domainMatcher(list = "") {
  const domains = new Set(list.split(",").map((d) => d.trim().toLowerCase().replace(/^\*?\./, "")).filter(Boolean));
  // The host, then each parent domain: a few Set lookups per request, however many domains are listed.
  return (host) => {
    for (let d = String(host ?? "").toLowerCase().replace(/\.$/, ""); d; d = d.slice(d.indexOf(".") + 1 || d.length)) {
      if (domains.has(d)) return d;
    }
  };
}

// Globals and message names shared between the page, worker and proxied pages, seeded per site.
// Sapphire's own names stay since extensions save them.
const runtimeName = /(?<![\w$])(?:\$scram[\w$]*|\$controller\$\w+|\$sw\$\w+|\$sapphireRouter|__scramjet_controller_channel)(?![\w$])/g;
const COOKIE_DB = `_${word(derive("shadow", "cookie-db"), 11)}`;

const replaceOnce = (text, from, to) => {
  if (text.split(from).length !== 2) throw new Error(`[obfuscation] expected ${from} once in the Scramjet controller; check it after a package update`);
  return text.replace(from, () => to);
};

/**
 * The seed-independent part of every site, built once at startup: minified shell files,
 * their DOM names and the minified proxy runtime. /sw.js is minified later, in buildSite.
 */
function prepareShell(publicPath, runtime) {
  const sources = new Map();
  readUiSources(publicPath, "", sources);
  for (const [path, text] of sources) {
    if (path === "/sw.js" || path.endsWith(".json")) continue;
    if (/[\uE002\uE003]/.test(text)) throw new Error(`[obfuscation] ${path} contains U+E002/U+E003, which mark UI strings`);
    // UI strings are marked before minifying, while helper names (toast, h, ...) are still readable.
    const withMarks = path.endsWith(".html") ? markHtmlScripts(text) : /\.m?js$/.test(path) ? markUiStrings(text) : text;
    // esbuild writes the marks as \uE002 escapes (it keeps output ASCII): back to the characters.
    sources.set(path, minifyAsset(path, withMarks).replace(/\\u[eE]00([23])/g, (m, n) => (n === "2" ? "\uE002" : "\uE003")));
  }
  return {
    sources,
    names: discoverNames(sources),
    runtime: new Map([...runtime].map(([url, file]) =>
      [url, url.endsWith(".wasm") ? readFileSync(file) : Buffer.from(minifyAsset(url, patchRuntime(url, readFileSync(file, "utf8"))))])),
  };
}

/**
 * The original, straightforward builder: what buildSite() must produce, kept for the tests to
 * compare against (test/obfuscation.test.mjs). Not used to serve.
 * `shell` is prepareShell(). Its `runtime` (Scramjet, transports, eruda, public/dist) moves
 * to seeded paths, and all references to the well-known paths are rewritten to match.
 */
/** The site's STomp layout (stomp.mjs): the same in referenceSite() and buildSite(). */
function siteStomp(seed, taken) {
  return stompLayout((label, length) => word(derive(seed, label), length), taken);
}
// sw.js imports STomp's worker from this site's directory (public/sw.js STOMP_SW).
const STOMP_SW_LINE = 'const STOMP_SW = ["/stomp/", "serviceWorker.js"];';

function referenceSite(seed, shell, reserved) {
  const { runtime } = shell;
  const config = proxyConfig(seed, reserved);
  const cloak = resolveCloak(process.env.SHADOW_CLOAK, seed);
  const sources = new Map(shell.sources);
  sources.set("/index.html", applyCloak(sources.get("/index.html") ?? "", cloak));

  let runtimeDir;
  for (let n = 0; !runtimeDir || reserved.has(runtimeDir); n++) runtimeDir = word(derive(seed, `runtime${n}`), 5);
  const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
  // The hash is in the name, so updates get a new URL. .mjs is served as .js (modules go by MIME type).
  const moved = new Map([...runtime].map(([url, bytes]) =>
    [url, `/${runtimeDir}/${word(derive(seed, url + sha(bytes)), 10)}${url.endsWith(".wasm") ? ".wasm" : ".js"}`]));
  const wispPath = `/${word(derive(seed, "wisp"), 7)}/`;
  // Seeded names of the same length (see runtimeName), so the wasm's copies can be swapped in place.
  // Plain words, not "$…": a page full of random $-globals would be a pattern of its own.
  const names = new Map();
  const rename = (name) => {
    if (!names.has(name)) names.set(name, word(derive(seed, `name${name}`), name.length));
    return names.get(name);
  };
  const scramtag = word(derive(seed, "scramtag"), 8);
  // The attributes Scramjet adds to proxied pages' elements: scramjet-attr-href (the original
  // value of a rewritten href) and scramjet-injected. Seeded words, lowercase like any HTML
  // attribute name, so the checks Scramjet makes on them still match.
  const attrPrefix = word(derive(seed, "attr"), 6);
  const injectedAttr = word(derive(seed, "injected"), 9);
  const moveRuntime = (text) => {
    for (const [from, to] of moved) text = text.replaceAll(from, to);
    text = text.replace(runtimeName, rename).replaceAll("scramtag", scramtag);
    text = text.replaceAll("scramjet-attr", attrPrefix).replaceAll("scramjet-injected", injectedAttr);
    // Only this server's own Wisp endpoint: custom Wisp servers keep /wisp/.
    return text.replaceAll("${location.host}/g4n8q2x/", `\${location.host}${wispPath}`);
  };
  for (const [path, text] of sources) sources.set(path, moveRuntime(text));
  const uiReserved = new Set([...reserved, runtimeDir, config.prefix.slice(1, -1)]);
  const { render, assetPath, assetDir } = buildUiRewrite(sources, seed, uiReserved, shell.names);
  const assets = [...sources.keys()].filter((path) => /\.(?:css|m?js)$/.test(path));
  // The worker precaches every current CSS/JS path and drops older ones.
  const stomp = siteStomp(seed, new Set([...reserved, runtimeDir, assetDir, config.prefix.slice(1, -1), wispPath.slice(1, -1)]));
  const swSource = sources.get("/sw.js")
    ?.replace("const UI_ASSETS = null;", () => `const UI_ASSETS = ${JSON.stringify(assets.map(assetPath))};`)
    .replace(STOMP_SW_LINE, () => `const STOMP_SW = ${JSON.stringify(stomp.worker)};`);

  // Stored gzipped only: nearly every browser accepts it, and a site drops from ~8 MB to ~3 MB.
  const served = new Map(); // request path -> { gzip, etag, cache, worker }
  const packed = new Map(); // body -> its gzip
  const add = (url, body, cache, worker = false) => {
    // Copied to its exact size: zlib returns small results as views into a 16 KB buffer.
    if (!packed.has(body)) packed.set(body, Buffer.from(gzipSync(body, { level: 4 })));
    served.set(url, { gzip: packed.get(body), cache, worker, etag: `W/"${crypto.createHash("sha256").update(body).digest("hex").slice(0, 32)}"` });
  };
  // Font cipher: pages carry Coptic letters that only this seed's fonts draw as real text.
  const table = cipherTable((label) => derive(seed, `cipher${label}`).readUInt32BE(0));
  const cipher = createFontCipher(table);
  const fontUrl = (key) => assetPath(`/fonts/${key}.ttf`).replace(/\.js$/, ".ttf");
  for (const [key, font] of cipher.fonts) add(fontUrl(key), font, "public, max-age=31536000, immutable");
  const pages = seededPages(seed, sources.keys(), new Set([...uiReserved, assetDir]), cipher);
  const pagesJson = JSON.stringify(pages);
  // The page's own stylesheets, for the Google Fonts they @import.
  const linkedCss = (path, html) => [...html.matchAll(/href=["']([^"']+\.css)["']/g)]
    .map((m) => sources.get(new URL(m[1], new URL(path, "http://shadow.invalid")).pathname) ?? "").join("\n");
  for (const [path, source] of sources) {
    if (path.endsWith(".json")) continue;
    const body = (path === "/sw.js" ? minifyAsset(path, render(path, swSource)) : render(path, source)) // the rest was minified once
      .replace(marked, (m, run) => cipherRun(cipher, run)).replaceAll(PAGES_MARKER, () => pagesJson).replaceAll(CIPHER_MARKER, () => JSON.stringify(table));
    if (path.endsWith(".html")) {
      const html = withStudyText(cipher.render(body, fontUrl, linkedCss(path, source), { title: framedOnly(path) }));
      add(path, html, "public, max-age=0, must-revalidate");
      const seeded = pages[PAGE_FILE.exec(path)?.[1]]?.[0];
      if (seeded) add(seeded, html, "public, max-age=0, must-revalidate");
    }
    else if (path === "/sw.js") {
      add(assetPath(path), body, "no-cache", true);
      add(path, body, "no-cache", true); // workers registered at /sw.js before update to this one: the original imports paths that are gone
    }
    else {
      add(assetPath(path), body, "public, max-age=31536000, immutable"); // the path changes whenever the file does
      add(path, body, "public, max-age=0, must-revalidate"); // the original URL gets the same renamed copy, never a mismatched one
    }
  }

  // Scramjet hides some of its files from stack traces and performance entries by name (maskedfiles).
  // Rename those too, and mask scramjet.js, which upstream leaves visible.
  const basename = (url) => moved.has(url) && posix.basename(moved.get(url));
  const injectName = basename("/controller/controller.inject.js");
  const scramjetName = basename("/scramjet/scramjet.js");
  const virtualWasm = `${word(derive(seed, "virtualwasm"), 8)}.js`;
  // The wasm last: it takes the names the scripts were given.
  for (const [url, bytes] of [...runtime].sort(([a], [b]) => a.endsWith(".wasm") - b.endsWith(".wasm"))) {
    const tag = derive(seed, `tag${url}`).subarray(0, 16); // per-deploy bytes, so no two deploys share a file hash
    let body;
    if (url.endsWith(".wasm")) {
      // The rewriter writes some runtime names into rewritten code itself ("$scramerr(", "/*scramtag").
      // Longest first, so "$scramjet" can't eat into "$scramjet$setrealmfn".
      let text = bytes.toString("latin1").replaceAll("scramtag", scramtag);
      for (const [from, to] of [...names].sort(([a], [b]) => b.length - a.length)) text = text.replaceAll(from, to);
      if (/\$scram|scramtag/.test(text)) throw new Error(`[obfuscation] ${url} still names a runtime global the scripts don't; check it after a package update`);
      body = Buffer.concat([Buffer.from(text, "latin1"), Buffer.from([0, 18, 1, 0x78]), tag]); // a custom section "x": still valid wasm
    } else {
      body = moveRuntime(bytes.toString("utf8")).replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "");
      if (url === "/controller/controller.api.js") {
        body = replaceOnce(body, 'virtualWasmPath:"scramjet.wasm.js"', `virtualWasmPath:"${virtualWasm}"`);
        body = replaceOnce(body, 'maskedfiles:["inject.js","scramjet.wasm.js"]', `maskedfiles:${JSON.stringify([injectName, virtualWasm, scramjetName].filter(Boolean))}`);
        // The cookie jar of every proxied site: a fixed name, so a new seed doesn't log everyone out.
        body = replaceOnce(body, 'indexedDB.open("__scramjet_controller"', `indexedDB.open("${COOKIE_DB}"`);
      }
      body += `\n/*${tag.toString("hex")}*/`;
    }
    add(moved.get(url), body, "public, max-age=31536000, immutable");
  }
  return { config, served, wispPath };
}

// ---------------------------------------------------------------------------
// Fast site builds. A site differs from the next only in seeded names and paths, so every file is
// compiled once into a template: the reference pipeline above, run with a slot in place of each
// seeded value. A build then joins strings (milliseconds, not the ~230 ms the reference takes),
// and compression runs on libuv's threadpool instead of blocking every other request.
// test/obfuscation.test.mjs checks the output is byte-for-byte referenceSite()'s.

// A slot is U+E000, an index into SLOT_KEYS, U+E001: only digits inside, so none of the passes that
// run after a slot is placed (runtime names, "scramtag", attribute names, ...) can match within one.
// Keys: "m<url>" moved runtime file, "n<name>" runtime global, "d<name>" DOM name, "a<path>" asset
// path, "g<url>" per-deploy tag, and "!..." for single values.
const SLOT_KEYS = [];
const slotIndex = new Map();
const slot = (key) => {
  if (!slotIndex.has(key)) slotIndex.set(key, SLOT_KEYS.push(key) - 1);
  return `\uE000${slotIndex.get(key)}\uE001`;
};
/** [literal, key, literal, key, ..., literal] */
const compile = (text) => text.split(/\uE000(\d+)\uE001/).map((part, i) => (i % 2 ? SLOT_KEYS[part] : part));
const fill = (parts, value) => {
  let out = parts[0];
  for (let i = 1; i < parts.length; i += 2) out += value(parts[i]) + parts[i + 1];
  return out;
};
/**
 * The same template with its literals encoded once, so a build copies bytes instead of encoding
 * megabytes of text again (that was most of what was left of a build's time).
 */
const encodeParts = (parts, encoding = "utf8") => parts.map((part, i) => (i % 2 ? part : Buffer.from(part, encoding)));
const fillBytes = (parts, value, encoding = "utf8") => {
  const list = [parts[0]];
  for (let i = 1; i < parts.length; i += 2) list.push(Buffer.from(value(parts[i]), encoding), parts[i + 1]);
  return Buffer.concat(list);
};

/** Templates for every file the shell serves, from prepareShell()'s output. Same for every seed. */
function compileShell(shell) {
  const { sources, names, runtime } = shell;
  for (const [path, text] of sources) {
    if (/[\uE000\uE001]/.test(text)) throw new Error(`[obfuscation] ${path} contains U+E000/U+E001, which templates use as markers`);
  }
  const renamable = new Set(names.renamable);
  const runtimeSha = new Map([...runtime].map(([url, bytes]) => [url, crypto.createHash("sha256").update(bytes).digest("hex")]));

  // The reference moveRuntime() and render(), with slots for everything seeded.
  const runtimeNames = new Set();
  const moveRuntime = (text) => {
    for (const url of runtime.keys()) text = text.replaceAll(url, slot(`m${url}`));
    text = text.replace(runtimeName, (name) => (runtimeNames.add(name), slot(`n${name}`))).replaceAll("scramtag", slot("!t"));
    text = text.replaceAll("scramjet-attr", slot("!ap")).replaceAll("scramjet-injected", slot("!ia"));
    return text.replaceAll("${location.host}/g4n8q2x/", `\${location.host}${slot("!w")}`);
  };
  const render = (path, text) => rewriteUiText(path, text, (n) => (renamable.has(n) ? slot(`d${n}`) : n), null).replace(assetReference, (original, quote, reference) => {
    const url = new URL(reference, new URL(path, "http://shadow.invalid"));
    if (!sources.has(url.pathname)) return original;
    return `${quote}${slot(`a${url.pathname}`)}${url.search}${url.hash}${quote}`;
  }).replace(marked, (m, run) => slot(`c${run}`)).replaceAll(PAGES_MARKER, () => slot("!pg")).replaceAll(CIPHER_MARKER, () => slot("!cf"));
  // The page's own stylesheets, for the Google Fonts they @import (font cipher).
  const linkedCss = (path, html) => [...html.matchAll(/href=["']([^"']+\.css)["']/g)]
    .map((m) => sources.get(new URL(m[1], new URL(path, "http://shadow.invalid")).pathname) ?? "").join("\n");

  const files = new Map(); // path -> { parts, html?, css? }
  for (const [path, text] of sources) {
    if (path.endsWith(".json") || path === "/index.html" || path === "/sw.js") continue;
    const parts = compile(render(path, moveRuntime(text)));
    // HTML goes through the font cipher as text; the rest is bytes from here on.
    files.set(path, path.endsWith(".html") ? { parts, css: linkedCss(path, text) } : { bytes: encodeParts(parts) });
  }
  // index.html carries the cloak, which depends on the seed: one template per cloak, made on first use.
  // Its runtime names are collected now: the wasm template below needs all of them.
  const indexHtml = sources.get("/index.html");
  if (indexHtml !== undefined) moveRuntime(indexHtml);
  const cloaked = new Map();
  const indexFor = (cloak) => {
    const key = cloak ? JSON.stringify(cloak) : "";
    if (!cloaked.has(key)) {
      const text = applyCloak(indexHtml ?? "", cloak);
      cloaked.set(key, { parts: compile(render("/index.html", moveRuntime(text))), css: linkedCss("/index.html", text) });
    }
    return cloaked.get(key);
  };
  // The worker, minified once here (the reference minifies it per site) with a stand-in for the
  // list of files it precaches. A string literal survives minification wherever it ends up.
  const UI_ASSETS = '"__shadow_ui_assets__"';
  const STOMP_MARK = '"__shadow_stomp_sw__"'; // STomp's [directory, script], per site
  let sw;
  if (sources.has("/sw.js")) {
    const source = sources.get("/sw.js");
    if (!source.includes(STOMP_SW_LINE)) throw new Error("[obfuscation] sw.js has no STOMP_SW line to fill in");
    const minified = minifyAsset("/sw.js", source.replace("const UI_ASSETS = null;", () => `const UI_ASSETS = ${UI_ASSETS};`).replace(STOMP_SW_LINE, () => `const STOMP_SW = ${STOMP_MARK};`));
    if (!minified.includes(UI_ASSETS)) throw new Error("[obfuscation] sw.js lost its UI_ASSETS marker in minification");
    if (minified.split(STOMP_MARK).length !== 2) throw new Error("[obfuscation] sw.js lost its STOMP_SW marker in minification");
    if (sources.get("/sw.js").includes(PAGES_MARKER) && !minified.includes(PAGES_MARKER)) throw new Error("[obfuscation] sw.js lost its pages marker in minification");
    sw = encodeParts(compile(render("/sw.js", moveRuntime(minified)).replace(UI_ASSETS, () => slot("!ui")).replace(STOMP_MARK, () => slot("!stomp"))));
  }
  // The CSS/JS the worker precaches, by original path (assetPath() of each, per site).
  const assets = [...sources.keys()].filter((path) => /\.(?:css|m?js)$/.test(path));

  const scripts = new Map(); // runtime url -> parts
  let wasm;
  const ordered = [...runtime].sort(([a], [b]) => a.endsWith(".wasm") - b.endsWith(".wasm"));
  for (const [url, bytes] of ordered) {
    if (url.endsWith(".wasm")) {
      // Longest first, so "$scramjet" can't eat into "$scramjet$setrealmfn".
      const names = [...runtimeNames].sort((a, b) => b.length - a.length);
      const pattern = new RegExp(["scramtag", ...names].map((n) => n.replace(/[$]/g, "\\$&")).join("|"), "g");
      const parts = compile(bytes.toString("latin1").replace(pattern, (m) => slot(m === "scramtag" ? "!t" : `n${m}`)));
      for (let i = 0; i < parts.length; i += 2) {
        if (/\$scram|scramtag/.test(parts[i])) throw new Error(`[obfuscation] ${url} still names a runtime global the scripts don't; check it after a package update`);
      }
      wasm = { url, parts: encodeParts(parts, "latin1") };
      continue;
    }
    let body = moveRuntime(bytes.toString("utf8")).replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "");
    if (url === "/controller/controller.api.js") {
      body = replaceOnce(body, 'virtualWasmPath:"scramjet.wasm.js"', `virtualWasmPath:"${slot("!vw")}"`);
      body = replaceOnce(body, 'maskedfiles:["inject.js","scramjet.wasm.js"]', `maskedfiles:${slot("!mf")}`);
      body = replaceOnce(body, 'indexedDB.open("__scramjet_controller"', `indexedDB.open("${COOKIE_DB}"`);
    }
    scripts.set(url, encodeParts(compile(`${body}\n/*${slot(`g${url}`)}*/`)));
  }
  // Identifies this shell's content in ETags, so a redeploy with changed files changes them.
  const hash = crypto.createHash("sha256").update(names.hash).update(JSON.stringify([...runtimeSha])).digest("hex");
  return { files, indexFor, sw, assets, scripts, wasm, runtimeSha, names, hash };
}

// Compression runs on libuv's threadpool, which also does every DNS lookup for proxied connections
// (start.js sizes it for that). At most two at a time, so a site build never queues up DNS behind
// ~170 files; pages and the worker go first, and a file someone is waiting for jumps the queue.
const GZIP_SLOTS = 2;
let gzipRunning = 0;
const gzipQueue = [];
const gzipNext = () => {
  while (gzipRunning < GZIP_SLOTS && gzipQueue.length) {
    const job = gzipQueue.shift();
    if (job.started) continue;
    job.started = true;
    gzipRunning++;
    gzip(job.body, { level: 4 }, (err, out) => {
      gzipRunning--;
      job.gzip = err ? gzipSync(job.body, { level: 4 }) : out;
      job.body = undefined;
      job.resolve(job);
      gzipNext();
    });
  }
};
/** `body` stays (for page() and clients without gzip) until `gzip` is ready. */
function compressed(body, urgent = false) {
  const job = { body, gzip: undefined, started: false };
  job.ready = new Promise((resolve) => (job.resolve = resolve));
  job.want = () => {
    if (job.started || job.gzip) return job.ready;
    gzipQueue.unshift(job); // its earlier queue entry is skipped once started
    gzipNext();
    return job.ready;
  };
  if (urgent) gzipQueue.unshift(job);
  else gzipQueue.push(job);
  gzipNext();
  return job;
}

/**
 * Everything one seed serves: proxy config, Wisp path and every file by request path, each as
 * { job, etag, cache, worker }. `job.gzip` is filled in shortly after (see compressed()).
 */
function buildSite(seed, shell, reserved) {
  const t = (shell.templates ??= compileShell(shell));
  const config = proxyConfig(seed, reserved);
  const cloak = resolveCloak(process.env.SHADOW_CLOAK, seed);

  let runtimeDir;
  for (let n = 0; !runtimeDir || reserved.has(runtimeDir); n++) runtimeDir = word(derive(seed, `runtime${n}`), 5);
  const moved = new Map([...t.runtimeSha].map(([url, sha]) =>
    [url, `/${runtimeDir}/${word(derive(seed, url + sha), 10)}${url.endsWith(".wasm") ? ".wasm" : ".js"}`]));
  const wispPath = `/${word(derive(seed, "wisp"), 7)}/`;
  const domNames = randomNames(t.names.renamable, t.names.found, seed);
  const build = derive(seed, `build${t.names.hash}`);
  let assetDir;
  for (let n = 0; !assetDir || reserved.has(assetDir) || assetDir === runtimeDir || assetDir === config.prefix.slice(1, -1); n++) assetDir = word(derive(seed, `assets${n}`), 5);
  const assetPath = (path) => `/${assetDir}/${word(derive(build, path), 10)}.${path.endsWith(".css") ? "css" : "js"}`;
  const basename = (url) => moved.has(url) && posix.basename(moved.get(url));
  // STomp (stomp.mjs): its own seeded directory and file names, served from disk.
  const stomp = siteStomp(seed, new Set([...reserved, runtimeDir, assetDir, config.prefix.slice(1, -1), wispPath.slice(1, -1)]));
  const virtualWasm = `${word(derive(seed, "virtualwasm"), 8)}.js`;

  const values = new Map();
  const value = (key) => {
    let v = values.get(key);
    if (v !== undefined) return v;
    const rest = key.slice(1);
    switch (key[0]) {
      case "m": v = moved.get(rest); break;
      case "n": v = word(derive(seed, `name${rest}`), rest.length); break;
      case "d": v = domNames.get(rest); break;
      case "a": v = assetPath(rest); break;
      case "g": v = derive(seed, `tag${rest}`).subarray(0, 16).toString("hex"); break;
      case "c": v = cipherRun(cipher, rest); break;
      case "!":
        if (rest === "t") v = word(derive(seed, "scramtag"), 8);
        else if (rest === "w") v = wispPath;
        else if (rest === "ap") v = word(derive(seed, "attr"), 6); // scramjet-attr-*: attributes on proxied pages' elements
        else if (rest === "ia") v = word(derive(seed, "injected"), 9);
        else if (rest === "ui") v = JSON.stringify(t.assets.map(assetPath));
        else if (rest === "stomp") v = JSON.stringify(stomp.worker);
        else if (rest === "vw") v = virtualWasm;
        else if (rest === "pg") v = JSON.stringify(pages);
        else if (rest === "cf") v = JSON.stringify(table);
        else if (rest === "mf") v = JSON.stringify([basename("/controller/controller.inject.js"), virtualWasm, basename("/scramjet/scramjet.js")].filter(Boolean));
    }
    if (v === undefined) throw new Error(`[obfuscation] no value for template slot ${key}`);
    values.set(key, v);
    return v;
  };

  const served = new Map(); // request path -> { job, etag, cache, worker }
  const tag = (id) => `W/"${derive(seed, `etag\0${t.hash}\0${id}`).toString("hex").slice(0, 32)}"`;
  const add = (paths, body, cache, id, worker = false) => {
    const job = compressed(body, worker || paths[0][0].endsWith(".html"));
    const etag = tag(id);
    for (const [path, pathCache] of paths) served.set(path, { job, etag, cache: pathCache ?? cache, worker });
  };
  const LONG = "public, max-age=31536000, immutable";
  const REVALIDATE = "public, max-age=0, must-revalidate";

  // Font cipher: pages carry Coptic letters that only this seed's fonts draw as real text.
  const table = cipherTable((label) => derive(seed, `cipher${label}`).readUInt32BE(0));
  const cipher = createFontCipher(table);
  const fontUrl = (key) => assetPath(`/fonts/${key}.ttf`).replace(/\.js$/, ".ttf");
  for (const [key, font] of cipher.fonts) add([[fontUrl(key)]], font, LONG, `font:${key}`);
  const pages = seededPages(seed, t.files.keys(), new Set([...reserved, runtimeDir, config.prefix.slice(1, -1), assetDir]), cipher);

  const page = (path, { parts, css, bytes }) => {
    if (path.endsWith(".html")) {
      const seeded = pages[PAGE_FILE.exec(path)?.[1]]?.[0];
      add([[path, REVALIDATE], ...(seeded ? [[seeded, REVALIDATE]] : [])], Buffer.from(withStudyText(cipher.render(fill(parts, value), fontUrl, css, { title: framedOnly(path) }))), REVALIDATE, path);
    }
    // The path changes whenever the file does; the original URL gets the same renamed copy, never a mismatched one.
    else add([[assetPath(path), LONG], [path, REVALIDATE]], fillBytes(bytes, value), LONG, path);
  };
  for (const [path, file] of t.files) page(path, file);
  if (t.indexFor) page("/index.html", t.indexFor(cloak));
  if (t.sw) {
    // Workers registered at /sw.js before an update to this one import paths that are gone: same body there.
    add([[assetPath("/sw.js")], ["/sw.js"]], fillBytes(t.sw, value), "no-cache", "/sw.js", true);
  }
  for (const [url, parts] of t.scripts) add([[moved.get(url), LONG]], fillBytes(parts, value), LONG, url);
  if (t.wasm) {
    const { url, parts } = t.wasm;
    const tagBytes = derive(seed, `tag${url}`).subarray(0, 16); // per-deploy bytes, so no two deploys share a file hash
    // A custom section "x": still valid wasm.
    add([[moved.get(url), LONG]], Buffer.concat([fillBytes(parts, value, "latin1"), Buffer.from([0, 18, 1, 0x78]), tagBytes]), LONG, url);
  }
  return { config, served, wispPath, stomp };
}

/**
 * Wires everything into the app, ahead of express.static so it wins for the same paths.
 * `runtime` maps each runtime file's well-known url to its file on disk; the caller mounts
 * those only when this returns undefined (obfuscation off). Otherwise returns
 * { page(path, host), wispPath(host) }.
 *
 * Each SHADOW_DOMAINS domain builds its site on first request (~0.2 s). Only the most recent
 * SHADOW_SITE_CACHE sites (default 300, ~3 MB each) stay in memory. Unknown Host headers get the
 * default site, so a made-up Host can't make the server build more.
 */
/** Internals for test/obfuscation.test.mjs. */
export const __testing = { prepareShell, referenceSite, buildSite };

/** `pass`: shadow-ops' createPagePass(), or null for the header-only swap. */
export function installObfuscation(app, { publicPath, runtime = new Map(), pass = null }) {
  const enabled = process.env.SHADOW_OBFUSCATE !== "off";
  const seed = process.env.SHADOW_UI_SEED || crypto.randomBytes(16).toString("hex");
  const listedDomain = domainMatcher(process.env.SHADOW_DOMAINS);

  const reserved = new Set(readdirSync(publicPath));
  const maxSites = Math.max(1, Number(process.env.SHADOW_SITE_CACHE) || 300);
  let shell; // prepareShell(), once, and only when obfuscation is on
  const sites = new Map(); // listed domain ("" = default) -> site, least recently used first
  const seedOf = (domain) => (domain ? derive(seed, `host:${domain}`).toString("hex") : seed);
  let libMounted = false;
  // One seeded path per domain for the ad network's loader: "/<6 letters>/<8 letters>.js".
  const libPath = (host) => {
    const built = site(host);
    if (built.libPath) return built.libPath;
    const domain = listedDomain(host) ?? "";
    const prefix = built.config.prefix.slice(1, -1);
    let dir;
    for (let n = 0; !dir || reserved.has(dir) || dir === prefix; n++) dir = word(derive(seedOf(domain), `lib${n}`), 6);
    return (built.libPath = `/${dir}/${word(derive(seedOf(domain), "libfile"), 8)}.js`);
  };
  const site = (host) => {
    const domain = listedDomain(host) ?? "";
    let built = sites.get(domain);
    if (built) sites.delete(domain); // re-added below, as the most recently used
    else built = buildSite(seedOf(domain), (shell ??= prepareShell(publicPath, runtime)), reserved);
    sites.set(domain, built);
    if (sites.size > maxSites) sites.delete(sites.keys().next().value);
    return built;
  };

  // Relays with their own hostname and TLS, for browsers that can reach them (public/assets/js/routes.js).
  const directRelays = (process.env.SHADOW_DIRECT_RELAYS ?? "").split(",").map((s) => s.trim()).filter((s) => /^wss:\/\/[^?#\s]+\/$/.test(s));
  app.get("/v1/api/config", (req, res) => {
    res.set("Cache-Control", "no-store");
    // lib: where this domain serves the ad network's loader (ad-loader.mjs), when index.js mounts it.
    // relays: only for browsers with a page pass, so asking for the config doesn't list them.
    const relays = directRelays.length && (!pass || pass.check(req)) ? { relays: directRelays } : {};
    // stomp: STomp's seeded layout for Roblox's sites (stomp.mjs). joinBridge: whether this server has
    // the fallback for Roblox games that aren't enabled for web (native-relay.mjs).
    const joinBridge = nativeBridgeReady();
    if (!enabled) return res.json({ stomp: { ...stompLayout().client, joinBridge }, ...relays });
    const built = site(req.hostname);
    res.json({ ...built.config, ...(libMounted ? { lib: libPath(req.hostname) } : {}), ...relays, stomp: { ...built.stomp.client, joinBridge } });
  });
  if (!enabled) return;
  site(); // build the default site at startup, so a broken source fails now and not on a request

  // Whether this request may see Shadow itself rather than the decoy: with a page pass gate, only with a
  // valid pass; without one, only when asked as the decoy's loader and Shadow's own tabs ask.
  const mayShowShadow = (req) => {
    if (pass) return pass.check(req);
    return req.get(DECOY_HEADER) === "XMLHttpRequest" || (req.get("Sec-Fetch-Dest") === "iframe" && req.get("Sec-Fetch-Site") === "same-origin");
  };

  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let path;
    try {
      path = posix.normalize(decodeURIComponent(req.path));
    } catch {
      return next();
    }
    if (path.endsWith("/")) path += "index.html";
    if (path === "/privacy") path = "/privacy.html";
    const asset = site(req.hostname).served.get(path);
    if (!asset) return next();
    if (DECOY && path.endsWith(".html")) {
      res.vary(DECOY_HEADER).vary("Sec-Fetch-Dest").vary("Sec-Fetch-Site");
      // Shadow's own tabs frame its pages: those skip the decoy, a direct visit never does.
      const ownFrame = req.get("Sec-Fetch-Dest") === "iframe" && req.get("Sec-Fetch-Site") === "same-origin";
      if (req.get(DECOY_HEADER) !== "XMLHttpRequest" && !ownFrame) return res.set("Cache-Control", "no-cache").type("html").send(DECOY);
      // Both of those headers are trivial to forge, so with a page pass gate the real page also needs a
      // valid page pass. A framed request without one gets the decoy, whose loader mints the pass and
      // swaps; an explicit real-page request without one gets 403 (the service worker's precache skips it).
      if (pass) {
        res.vary("Cookie").vary("X-Shadow-Pass");
        if (!pass.check(req)) {
          res.set("Cache-Control", "no-store").type("html");
          return req.get(DECOY_HEADER) === "XMLHttpRequest" ? res.status(403).send(DECOY) : res.send(DECOY);
        }
      }
    }
    res.set("Cache-Control", DECOY && pass && path.endsWith(".html") ? "private, no-store" : asset.cache);
    if (asset.worker) res.set("Service-Worker-Allowed", "/"); // registered with scope "/" from outside its folder
    res.set("ETag", asset.etag);
    res.vary("Host"); // one URL, a different body per domain: shared caches must not mix them
    res.vary("Accept-Encoding");
    res.type(posix.extname(path));
    // Stored compressed (see buildSite), so not compressed per request; compression() skips a
    // response that already is. The rare client without gzip gets it unpacked.
    const send = ({ body, gzip }) => {
      if (!req.acceptsEncodings("gzip")) return res.send(body ?? gunzipSync(gzip));
      if (!gzip) return res.send(body); // compression() packs it for this one response
      res.set("Content-Encoding", "gzip");
      res.send(gzip);
    };
    // A site built moments ago may still be compressing on the threadpool: wait for this file.
    if (asset.job.gzip || !req.acceptsEncodings("gzip")) return send(asset.job);
    asset.job.want().then(send, next);
  });
  const page = (path, host) => {
    const asset = site(host).served.get(path);
    if (!asset) return undefined;
    const bytes = asset.job.body ?? gunzipSync(asset.job.gzip);
    return path.endsWith(".wasm") ? Buffer.from(bytes) : bytes.toString();
  };
  return {
    page,
    /**
     * Answers a missing path. Shadow's own 404 names the site, so until the visitor may see Shadow (see
     * mayShowShadow) it is the decoy site's 404 instead: a made-up URL on any domain or mirror looks like the
     * study site. Not cacheable by shared caches (Bunny included): the answer depends on the pass.
     */
    notFound(req, res) {
      res.status(404);
      if (DECOY) {
        res.vary(DECOY_HEADER).vary("Sec-Fetch-Dest").vary("Sec-Fetch-Site");
        if (pass) res.vary("Cookie").vary("X-Shadow-Pass");
        res.set("Cache-Control", "private, no-store");
        if (!mayShowShadow(req)) return res.type("html").send(NOT_FOUND);
      }
      res.vary("Host");
      const shadow404 = page("/404.html", req.hostname);
      if (shadow404) return res.type("html").send(shadow404);
      res.sendFile(join(publicPath, "404.html"));
    },
    wispPath: (host) => site(host).wispPath,
    /** For a member add-on's own tunnel: the Wisp path and one more seeded folder, which Caddy can tell by its shape. */
    addonPath: (host) => (site(host).addonPath ??= site(host).wispPath + word(derive(seedOf(listedDomain(host) ?? ""), "addon"), 7) + "/"),
    /** Serve `handle` at each domain's seeded ad-loader path, and announce it in /v1/api/config. */
    mountLib(handle) {
      libMounted = true;
      app.use((req, res, next) => (req.method === "GET" && req.path === libPath(req.hostname) ? handle(req, res) : next()));
    },
    proxyConfig: (host) => site(host).config,
    stomp: (host) => site(host).stomp,
  };
}
