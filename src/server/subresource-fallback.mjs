// Answers proxied subresource requests that never reached the service worker.
//
// Chrome doesn't put an iframe that has no src (about:blank) under its parent's service worker. A
// proxied page that builds one and writes <script src> or <link rel=stylesheet> into it (Arkose's
// FunCaptcha and HUMAN's captcha both do) sends those loads straight here. Without this they got
// Shadow's 404 page and the captcha never finished.
//
// Only what such a document loads as a subresource is answered: scripts, styles, images, fonts and
// media, from Shadow's own pages (Sec-Fetch-Site: same-origin), over http(s), never to private
// addresses. Scripts come back wrapped so the Scramjet client already running in that document
// rewrites them before they run, the same as the service worker would have. Stylesheets get their
// url()s pointed back through the proxy. Nothing else (pages, workers, fetch()) is answered here.
import http from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";

// Same rule as Wisp's: no private, loopback, link-local or reserved targets.
export function privateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

const DESTS = new Set(["script", "style", "image", "font", "audio", "video", "track"]);
const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT = 15_000;
const MAX_REDIRECTS = 5;
const FORWARD = ["accept", "accept-language", "user-agent", "range", "if-none-match", "if-modified-since"];
const PASS_BACK = ["content-type", "cache-control", "etag", "last-modified", "expires", "content-range", "accept-ranges"];

/** The two codecs tabs.js can use: the built-in one and the per-deploy keyed one. */
export function makeCodec(codecKey) {
  const xor = codecKey
    ? (s) => [...s].map((c, i) => String.fromCharCode(c.charCodeAt(0) ^ (codecKey.charCodeAt(i % codecKey.length) - 48))).join("")
    : (s) => [...s].map((c, i) => (i % 2 ? String.fromCharCode(c.charCodeAt(0) ^ 2) : c)).join("");
  return {
    encode: (url) => encodeURIComponent(xor(url)).replace(/['()]/g, (c) => "%" + c.charCodeAt(0).toString(16)),
    decode: (enc) => {
      const [input, ...search] = enc.split("?");
      const out = xor(decodeURIComponent(input));
      return search.length ? out + "?" + search.join("?") : out;
    },
  };
}

/** Splits /<prefix><controller>/<frame>/<encoded>?<scramjet params> into its parts, or null. */
export function parseProxied(rawUrl, prefix, codec) {
  const q = rawUrl.indexOf("?");
  const path = q < 0 ? rawUrl : rawUrl.slice(0, q);
  if (!path.startsWith(prefix)) return null;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length < 3 || !parts[0] || !parts[1]) return null;
  let target;
  try {
    target = new URL(codec.decode(parts.slice(2).join("/")));
  } catch {
    return null;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return null;
  const params = new URLSearchParams(q < 0 ? "" : rawUrl.slice(q + 1));
  return { base: prefix + parts[0] + "/" + parts[1] + "/", target, initiator: params.get("$io") };
}

/** Points a stylesheet's url() and @import references back through the proxy. */
export function rewriteCss(css, sheetUrl, toProxied) {
  const swap = (ref) => {
    const v = ref.trim();
    if (!v || /^(data|blob|about|javascript):/i.test(v) || v.startsWith("#")) return null;
    try {
      return toProxied(new URL(v, sheetUrl).href);
    } catch {
      return null;
    }
  };
  return css
    .replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (m, q, ref) => {
      const to = swap(ref);
      return to ? `url(${q}${to}${q})` : m;
    })
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, ref) => {
      const to = swap(ref);
      return to ? `@import ${q}${to}${q}` : m;
    });
}

/**
 * The script, wrapped: run through the document's own Scramjet rewriter (the global named by its
 * config's rewritefn), then evaluated. Synchronous, so document.write()n scripts keep their order.
 * A document Scramjet never hooked runs it unchanged, which is what it would have got anyway.
 */
export function wrapScript(source, url) {
  return (
    `(()=>{var s=${JSON.stringify(source)};` +
    `try{var c=globalThis[Symbol.for("scramjet client global")],f=c&&c.config&&globalThis[c.config.globals.rewritefn];if(typeof f=="function")s=f(s)}catch(e){}` +
    `(0,eval)(s+"\\n//# sourceURL="+${JSON.stringify(url)})})();`
  );
}

const lookupPublic = (allowPrivate) => (host, opts, cb) =>
  dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = allowPrivate ? addrs : addrs.filter((a) => !privateAddress(a.address));
    if (!ok.length) return cb(Object.assign(new Error("private address"), { code: "EPRIVATE" }));
    if (opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });

function request(url, headers, method, allowPrivate) {
  return new Promise((resolve, reject) => {
    // Node skips `lookup` for an address written as an IP, so check those here.
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!allowPrivate && isIP(host) && privateAddress(host)) return reject(Object.assign(new Error("private address"), { code: "EPRIVATE" }));
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(url, { method, headers, lookup: lookupPublic(allowPrivate), timeout: TIMEOUT }, resolve);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * Express middleware. `configFor(host)` gives { prefix, codecKey } for a host (codecKey empty for
 * the built-in codec). `limit`: optional rate-limit middleware, run only on requests this answers.
 * Calls next() for anything it doesn't answer.
 */
export function subresourceFallback({ configFor, allowPrivate = false, limit }) {
  return async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const { prefix, codecKey } = configFor(req.hostname);
    if (!req.path.startsWith(prefix)) return next();
    // Shadow's own documents only: other sites can't use this as an open proxy through <img>/<script>.
    if (req.get("sec-fetch-site") !== "same-origin" || !DESTS.has(req.get("sec-fetch-dest"))) return next();
    const codec = makeCodec(codecKey);
    const parsed = parseProxied(req.originalUrl, prefix, codec);
    if (!parsed) return next();
    if (limit) {
      let passed = false;
      limit(req, res, () => (passed = true));
      if (!passed) return; // the limiter answered 429
    }
    const dest = req.get("sec-fetch-dest");

    const headers = {};
    for (const name of FORWARD) if (req.get(name)) headers[name] = req.get(name);
    if (parsed.initiator && /^https?:\/\/[^/]+$/.test(parsed.initiator)) headers.referer = parsed.initiator + "/";

    let url = parsed.target;
    let upstream;
    try {
      for (let hops = 0; ; hops++) {
        upstream = await request(url, headers, req.method, allowPrivate);
        const loc = upstream.headers.location;
        if (upstream.statusCode >= 300 && upstream.statusCode < 400 && loc && hops < MAX_REDIRECTS) {
          upstream.resume();
          url = new URL(loc, url);
          if (url.protocol !== "https:" && url.protocol !== "http:") return res.sendStatus(502);
          continue;
        }
        break;
      }
    } catch (e) {
      return res.sendStatus(e.code === "EPRIVATE" ? 403 : 502);
    }

    res.status(upstream.statusCode);
    for (const name of PASS_BACK) if (upstream.headers[name]) res.set(name, upstream.headers[name]);
    res.set("X-Content-Type-Options", "nosniff");
    const type = String(upstream.headers["content-type"] ?? "");
    const ok = upstream.statusCode >= 200 && upstream.statusCode < 300;
    const isScript = dest === "script" && ok && !/json|html|css|image|font/i.test(type);
    const isCss = dest === "style" && ok;

    if (req.method === "HEAD" || (!isScript && !isCss)) {
      if (upstream.headers["content-length"]) res.set("content-length", upstream.headers["content-length"]);
      if (req.method === "HEAD") {
        upstream.resume();
        return res.end();
      }
      let seen = 0;
      upstream.on("data", (chunk) => {
        seen += chunk.length;
        if (seen > MAX_BYTES) upstream.destroy();
      });
      upstream.pipe(res);
      upstream.on("error", () => res.destroy());
      return;
    }

    // Scripts and stylesheets are rewritten, so read them whole (capped).
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of upstream) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new Error("too large");
        chunks.push(chunk);
      }
    } catch {
      return res.headersSent ? res.destroy() : res.sendStatus(502);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (isScript) {
      res.type("text/javascript; charset=utf-8");
      return res.send(wrapScript(text, url.href));
    }
    res.type("text/css; charset=utf-8");
    res.send(rewriteCss(text, url, (abs) => parsed.base + codec.encode(abs)));
  };
}
