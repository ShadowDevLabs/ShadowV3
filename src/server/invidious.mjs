// Invidious at /in/ on every domain Shadow serves (Caddy's on-demand TLS already covers them all).
//
// Starting Shadow starts Invidious too: a Docker Compose project (Invidious, invidious-companion,
// Postgres) bound to localhost, with its secrets made once and kept in data/invidious/. Shadow then
// proxies /in/ to it.
//
// Invidious can't run under a path: its pages, scripts, API answers and video manifests all use
// root URLs (/watch, /api/v1/..., /vi/..., /companion/...). So responses are rewritten on the way
// through (prefixHtml and friends below), and each page gets a small script first that does the
// same for URLs its scripts build at run time (fetch, XHR, history, src/href setters).
//
// Environment:
//   SHADOW_INVIDIOUS=off                   don't start or serve it
//   SHADOW_INVIDIOUS_URL                   use an Invidious that's already running instead (no Docker)
//   SHADOW_INVIDIOUS_COMPANION_URL         its companion, if it has one (e.g. http://127.0.0.1:8282)
//   SHADOW_INVIDIOUS_PORT / _COMPANION_PORT localhost ports for the Docker one (3000 / 8282)
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";

export const PREFIX = "/in";

// Invidious's own top-level paths, for scripts and JSON (where a string starting with "/" may be
// text, not a URL). HTML attributes, CSS and manifests take every root path.
const ROOTS = [
  "api", "watch", "embed", "channel", "c", "user", "u", "playlist", "playlists", "feed", "search", "results",
  "vi", "ggpht", "sb", "s_p", "yts", "videoplayback", "latest_version", "companion", "css", "js", "fonts",
  "videojs", "login", "logout", "signout", "preferences", "subscription_manager", "subscriptions",
  "toggle_theme", "watch_history", "data_control", "token_manager", "licenses", "privacy", "redirect",
  "hashtag", "post", "shorts", "live", "mark_watched", "mark_unwatched", "clear_watch_history",
  "subscription_ajax", "playlist_ajax", "add_playlist_items", "edit_playlist", "create_playlist",
  "delete_playlist", "authorize_token", "change_password", "delete_account", "modify_notifications",
  "notifications", "opensearch.xml", "favicon", "apple-touch-icon", "site.webmanifest",
  "browserconfig.xml", "robots.txt", "attribution_tracking", "e", "v", "w", "channels", "download",
  "comments", "storyboards", "captions", "manifest", "proxy", "about", "community",
].map((r) => r.replace(/\./g, "\\.")).join("|");
// A path that's already ours, or protocol-relative ("//host"): left alone.
const NOT_OURS = `(?!/)(?!in(?:[/?#"'\\s]|$))`;

/** Absolute links back to the site itself ("https://example.com/watch") get the prefix too. */
function prefixOwnHost(text, host) {
  if (!host) return text;
  const h = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(https?:(?:\\\\?/){2}${h})(\\\\?/)${NOT_OURS}`, "gi"), `$1$2in$2`);
}

/** Quoted strings that are Invidious paths ('/api/v1/...', "/watch?v=", JSON "\/vi\/..."): for scripts and JSON. */
export function prefixScript(text) {
  return text
    .replace(new RegExp(`(\\\\?["'\`])(\\\\?/)(?=(?:${ROOTS})(?:[/?#.\\\\"'\`]|$))`, "g"), (m, q, slash) => `${q}${slash}in${slash}`)
    .replace(/(["'`])\/\1/g, `$1${PREFIX}/$1`); // "/" alone: the home page
}

/** CSS url(/...) */
export function prefixCss(text) {
  return text.replace(new RegExp(`url\\(\\s*(["']?)/${NOT_OURS}`, "g"), `url($1${PREFIX}/`);
}

const ATTRS = "href|src|action|poster|formaction|content|data-[\\w-]+|xlink:href|manifest|background";

/** HTML: URL attributes, srcset, inline styles and scripts, and the runtime script first in <head>. */
export function prefixHtml(text, host) {
  let out = text
    .replace(new RegExp(`(\\s(?:${ATTRS})\\s*=\\s*)(["']?)/${NOT_OURS}`, "gi"), `$1$2${PREFIX}/`)
    .replace(/(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi, (m, a, q, v) => a + q + v.replace(/(^|,\s*)\/(?!\/)(?!in\/)/g, `$1${PREFIX}/`) + q)
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (m, open, body, close) => open + prefixScript(body) + close)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, open, body, close) => open + prefixCss(body) + close)
    .replace(/(\sstyle\s*=\s*)(["'])([^"']*)\2/gi, (m, a, q, v) => a + q + prefixCss(v) + q);
  out = prefixOwnHost(out, host);
  // Before any of the page's own scripts.
  const shim = `<script>${RUNTIME}</script>`;
  return /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (m) => m + shim) : shim + out;
}

/** DASH/HLS manifests, caption and storyboard files: every root path. */
export function prefixManifest(text, host) {
  const out = text
    .replace(new RegExp(`(>\\s*|["'=]\\s*|^)/${NOT_OURS}(?=[\\w.~%-])`, "gm"), `$1${PREFIX}/`)
    .replace(new RegExp(`(\\s)/(?=(?:${ROOTS})/)`, "g"), `$1${PREFIX}/`);
  return prefixOwnHost(out, host);
}

/** A redirect's Location. */
export function prefixLocation(location, host, upstream) {
  if (!location) return location;
  let loc = location;
  for (const base of [upstream, host && `https://${host}`, host && `http://${host}`]) {
    if (base && loc.startsWith(base + "/")) loc = loc.slice(base.length);
  }
  if (loc.startsWith("/") && !loc.startsWith("//") && !/^\/in(\/|$|\?)/.test(loc)) return PREFIX + loc;
  return loc;
}

// The page side: URLs built while the page runs. Kept small; it's on every page.
const RUNTIME = `(()=>{const P=${JSON.stringify(PREFIX)};const fix=(u)=>typeof u==="string"&&u[0]==="/"&&u[1]!=="/"&&!/^\\/in(\\/|$|\\?)/.test(u)?P+u:u;
const f=window.fetch;window.fetch=function(i,o){return f.call(this,typeof i==="string"?fix(i):i,o)};
const xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u,...r){return xo.call(this,m,typeof u==="string"?fix(u):u,...r)};
for(const k of["pushState","replaceState"]){const h=history[k];history[k]=function(s,t,u){return h.call(this,s,t,typeof u==="string"?fix(u):u)}}
const wo=window.open;window.open=function(u,...r){return wo.call(this,typeof u==="string"?fix(u):u,...r)};
const sa=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){return sa.call(this,n,/^(src|href|action|poster|data-src)$/i.test(n)?fix(String(v)):v)};
for(const[C,p]of[[HTMLMediaElement,"src"],[HTMLSourceElement,"src"],[HTMLImageElement,"src"],[HTMLAnchorElement,"href"],[HTMLFormElement,"action"],[HTMLScriptElement,"src"],[HTMLLinkElement,"href"],[HTMLTrackElement,"src"],[HTMLVideoElement,"poster"],[HTMLIFrameElement,"src"]]){const d=Object.getOwnPropertyDescriptor(C.prototype,p);if(d&&d.set)Object.defineProperty(C.prototype,p,{...d,set(v){d.set.call(this,fix(String(v)))}})}
})();`;

const TEXT = /^(text\/html|text\/css|text\/javascript|application\/(javascript|json|xml|rss\+xml|atom\+xml|opensearchdescription\+xml|dash\+xml|x-mpegurl|vnd\.apple\.mpegurl)|text\/vtt|text\/xml|audio\/mpegurl|application\/manifest\+json)/i;

function rewriteBody(type, text, host) {
  if (/html/i.test(type)) return prefixHtml(text, host);
  if (/css/i.test(type)) return prefixOwnHost(prefixCss(text), host);
  if (/javascript|json/i.test(type)) return prefixOwnHost(prefixScript(text), host);
  return prefixManifest(text, host);
}

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "host", "content-length"]);

/**
 * Express middleware for /in. `upstream()`: Invidious's base URL, or null while it isn't up.
 * `companion()`: invidious-companion's base URL (it serves under /companion), or null.
 */
export function invidiousProxy({ upstream, companion }) {
  return async (req, res, next) => {
    if (req.path === "" || req.originalUrl === PREFIX) return res.redirect(301, PREFIX + "/");
    const base = upstream();
    if (!base) {
      res.status(503).set("Retry-After", "30").type("html");
      return res.send("<!doctype html><meta charset=utf-8><title>Starting…</title><p style=\"font:16px system-ui;padding:2em\">Invidious is starting. Try again in a minute.</p>");
    }
    const path = req.originalUrl.slice(PREFIX.length) || "/";
    const target = path.startsWith("/companion/") && companion() ? companion() + path : base + path;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase()) && v !== undefined) headers[k] = v;
    if (headers.cookie) {
      headers.cookie = headers.cookie.split(";").filter(part => !/^__Host-shadow-(member|challenge)=/.test(part.trim())).join(";").trim();
      if (!headers.cookie) delete headers.cookie;
    }
    headers["x-forwarded-host"] = req.headers.host ?? "";
    headers["x-forwarded-proto"] = req.protocol;
    headers["x-forwarded-prefix"] = PREFIX;
    if (req.get("referer")) headers.referer = req.get("referer").replace(/(\/\/[^/]+)\/in(?=\/|$)/, "$1");
    let up;
    try {
      up = await fetch(target, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : Readable.toWeb(req),
        duplex: "half",
        redirect: "manual",
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      if (res.headersSent) return;
      return res.status(502).type("text").send("Couldn't reach Invidious.");
    }
    const host = req.headers.host;
    const type = up.headers.get("content-type") ?? "";
    res.status(up.status);
    for (const [k, v] of up.headers) {
      const key = k.toLowerCase();
      if (HOP.has(key) || key === "content-encoding" || key === "set-cookie") continue;
      if (key === "location") res.set("location", prefixLocation(v, host, base));
      else res.set(k, v);
    }
    // Cookies scoped to /in, so Invidious's don't mix with the rest of the site.
    const cookies = up.headers.getSetCookie?.() ?? [];
    if (cookies.length) res.set("set-cookie", cookies.map((c) => c.replace(/;\s*path=[^;]*/i, "").replace(/;\s*domain=[^;]*/i, "") + `; Path=${PREFIX}/`));
    if (req.method === "HEAD" || !up.body) return res.end();
    if (TEXT.test(type)) {
      const text = await up.text();
      res.removeHeader("etag"); // a different body than Invidious's
      return res.send(rewriteBody(type, text, host));
    }
    // Media and images: streamed through as they are (fetch undid any compression).
    if (up.headers.get("content-length") && !up.headers.get("content-encoding")) res.set("content-length", up.headers.get("content-length"));
    const body = Readable.fromWeb(up.body);
    res.on("close", () => body.destroy());
    body.pipe(res);
  };
}

/** Whether this machine can run the Docker one. */
function dockerReady() {
  const run = (args) => spawnSync("docker", args, { stdio: "ignore", timeout: 15_000 }).status === 0;
  return run(["compose", "version"]) && run(["info"]);
}

function compose({ dir, port, companionPort, secrets }) {
  return `# Made by Shadow (src/server/invidious.mjs). Shadow serves it at /in/ on every domain.
# Edits are kept until data/invidious/secrets.json is removed; then this is rewritten.
name: shadow-invidious
services:
  invidious:
    image: quay.io/invidious/invidious:latest
    restart: unless-stopped
    ports: ["127.0.0.1:${port}:3000"]
    environment:
      INVIDIOUS_CONFIG: |
        db:
          dbname: invidious
          user: kemal
          password: ${secrets.dbPassword}
          host: invidious-db
          port: 5432
        check_tables: true
        invidious_companion:
          - private_url: "http://companion:8282/companion"
        invidious_companion_key: "${secrets.companionKey}"
        hmac_key: "${secrets.hmacKey}"
        # No domain: links stay relative, so it works on every domain Shadow serves.
        https_only: false
        registration_enabled: true
        login_enabled: true
        popular_enabled: true
        statistics_enabled: false
    healthcheck:
      test: wget -nv --tries=1 --spider http://127.0.0.1:3000/api/v1/trending || exit 1
      interval: 30s
      timeout: 5s
      retries: 2
    logging:
      options: { max-size: "1G", max-file: "4" }
    depends_on: [invidious-db]

  companion:
    image: quay.io/invidious/invidious-companion:latest
    restart: unless-stopped
    ports: ["127.0.0.1:${companionPort}:8282"]
    environment:
      SERVER_SECRET_KEY: "${secrets.companionKey}"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    volumes:
      - companioncache:/var/tmp/youtubei.js:rw
    logging:
      options: { max-size: "1G", max-file: "4" }

  invidious-db:
    image: docker.io/library/postgres:14
    restart: unless-stopped
    volumes:
      - postgresdata:/var/lib/postgresql/data
    environment:
      POSTGRES_DB: invidious
      POSTGRES_USER: kemal
      POSTGRES_PASSWORD: ${secrets.dbPassword}
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U kemal -d invidious"]

volumes:
  postgresdata:
  companioncache:
`;
}

/**
 * Starts (or finds) Invidious. Never blocks Shadow: resolves at once with
 * { upstream(), companion() } that answer null until it's reachable.
 */
export function startInvidious({ dataDir, manage = true }) {
  let up = null;
  let comp = null;
  const handle = { upstream: () => up, companion: () => comp, enabled: true };
  if (process.env.SHADOW_INVIDIOUS === "off") return { ...handle, enabled: false };

  const watch = (base, companionBase) => {
    const check = async () => {
      try {
        const res = await fetch(base + "/api/v1/stats", { signal: AbortSignal.timeout(5000) });
        if (res.status < 500) {
          if (!up) console.log(`[invidious] serving at ${PREFIX}/`);
          up = base;
          comp = companionBase;
          return;
        }
      } catch {}
      up = null;
    };
    check();
    setInterval(check, 15_000).unref();
  };

  if (process.env.SHADOW_INVIDIOUS_URL) {
    watch(process.env.SHADOW_INVIDIOUS_URL.replace(/\/$/, ""), process.env.SHADOW_INVIDIOUS_COMPANION_URL?.replace(/\/$/, "") || null);
    return handle;
  }
  const port = Number(process.env.SHADOW_INVIDIOUS_PORT) || 3000;
  const companionPort = Number(process.env.SHADOW_INVIDIOUS_COMPANION_PORT) || 8282;
  if (!manage) {
    // Another Shadow process (cluster mode) runs Docker: just use it.
    watch(`http://127.0.0.1:${port}`, `http://127.0.0.1:${companionPort}`);
    return handle;
  }
  if (!dockerReady()) {
    console.warn(`[invidious] off: needs Docker with the compose plugin (or set SHADOW_INVIDIOUS_URL; SHADOW_INVIDIOUS=off hides this)`);
    return { ...handle, enabled: false };
  }

  const dir = join(dataDir, "invidious");
  mkdirSync(dir, { recursive: true });
  const secretsFile = join(dir, "secrets.json");
  const file = join(dir, "docker-compose.yml");
  let secrets;
  try {
    secrets = JSON.parse(readFileSync(secretsFile, "utf8"));
  } catch {
    secrets = {
      dbPassword: randomBytes(18).toString("hex"),
      hmacKey: randomBytes(32).toString("hex"),
      companionKey: randomBytes(8).toString("hex"), // exactly 16 characters, as the companion requires
    };
    writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    writeFileSync(file, compose({ dir, port, companionPort, secrets }));
  }
  if (!existsSync(file)) writeFileSync(file, compose({ dir, port, companionPort, secrets }));

  console.log("[invidious] starting (docker compose up -d; the first time pulls the images)");
  const child = spawn("docker", ["compose", "-f", file, "up", "-d", "--remove-orphans"], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
  child.on("exit", (code) => {
    if (code !== 0) console.warn(`[invidious] docker compose failed (${code}): ${err.trim().split("\n").pop()}`);
  });
  watch(`http://127.0.0.1:${port}`, `http://127.0.0.1:${companionPort}`);
  return handle;
}

/**
 * GET handler: {ok} — whether Invidious can actually fetch a video right now, not just serve its
 * pages (when YouTube rate-limits the server, pages load but every video fails with a 429). The
 * new tab page asks this before pointing its Invidious shortcut at /in/. Cached for 5 minutes.
 */
export function invidiousHealth({ upstream }) {
  let cached = null;
  let pending = null;
  async function check() {
    const base = upstream?.();
    if (!base) return false;
    try {
      const r = await fetch(base + "/api/v1/videos/jNQXAC9IVRw?fields=title", { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return false;
      const data = await r.json();
      return typeof data?.title === "string" && data.title.length > 0;
    } catch {
      return false;
    }
  }
  return async (req, res) => {
    if (!cached || Date.now() - cached.at > 5 * 60_000) {
      pending ??= check().then((ok) => { cached = { ok, at: Date.now() }; pending = null; });
      await pending;
    }
    res.set("Cache-Control", "no-store").json({ ok: cached.ok });
  };
}
