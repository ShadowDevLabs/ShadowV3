// Games from github.com/gmshelf and gn-math (listed in public/books/learningcourses.json as /books/shelf/<repo>/<path>).
// jsDelivr serves their .html as text/plain, so a frame would show the source: they go through here,
// which sets the type. Not under /books/files/: Caddy and the mirror answer that prefix on some servers.
import { extname } from "node:path";
import { Readable } from "node:stream";

// Pinned, so a push to those repos can't change what runs on Shadow's origin. To update one, change
// its commit and check that the catalog's paths still exist in it.
const REPOS = [
  ["seraph", "gmshelf/seraph", "f85b090efa63aaa05e4d00457c4d6a04e3b161a7"],
  ["truffled", "gmshelf/truffled", "bb218277d3462b3499bdc9cff86ae82ac4e7b065"],
  ["ugs", "gmshelf/ugs", "2d35bd2e395beea42ed12bcc0913eb24e5aebb60"],
  ["gnmath", "gn-math/html", "3e724c78afb92f23700141dfc54775b67d283dfb"],
  ["ckv", "gmshelf/ckv", "fb3ea866ec92cdb1876e601b525113161315a2d2"],
].reduce((map, [name, repo, commit]) => map.set(name, { repo, commit }), new Map());

// About 240 Flash pages in ugs were mangled into player.load("$1"); the file they mean is still in the
// page's <embed>, or its <param name="movie"> (stale on some pages, so second).
const fixMovie = (html) => {
  const movie = (/<embed\s+src="([^"]+\.swf)"/.exec(html) ?? /name="movie"\s+value="([^"]+\.swf)"/.exec(html))?.[1];
  return movie ? html.replace('.load("$1")', () => `.load(${JSON.stringify(movie)})`) : html;
};

/** Sends the file at `url`, or at `raw` (if there is one) when that host refuses it. `page` turns HTML into a page; without it, it's sent as text. */
async function send(req, res, { url, raw, page, fetchImpl, notFound }) {
  const gone = new AbortController();
  res.on("close", () => gone.abort()); // the visitor left: stop downloading on their behalf
  // Compressed, as browsers ask: the CDN keeps those copies close (10 ms, against 250 ms uncompressed).
  // Not for ranges and HEAD, which have to count the file's own bytes.
  const headers = { "accept-encoding": req.headers.range || req.method === "HEAD" ? "identity" : "br, gzip" };
  if (req.headers.range) headers.range = req.headers.range;
  const get = async (from) => {
    // 20 s to answer; the download itself can take longer.
    const slow = setTimeout(() => gone.abort(), 20_000);
    try {
      const ask = () => fetchImpl(from, { method: req.method, headers, signal: gone.signal });
      // Once more if the connection dropped: many games don't start with a file missing.
      return await ask().catch((err) => (gone.signal.aborted ? Promise.reject(err) : ask()));
    } finally {
      clearTimeout(slow);
    }
  };
  try {
    let upstream = await get(url.href);
    // jsDelivr refuses files over 20 MB and some whole accounts, githack some files; GitHub serves them.
    if (raw && (upstream.status === 403 || upstream.status === 429 || upstream.status >= 500)) {
      await upstream.body?.cancel();
      upstream = await get(raw);
    }
    if (upstream.status === 404) {
      await upstream.body?.cancel();
      return notFound(req, res);
    }
    const type = extname(url.pathname) || "bin";
    const html = /^\.x?html?$/i.test(type);
    if (page && html && upstream.status === 200 && req.method === "GET") {
      return res.set("Cache-Control", "public, max-age=86400").type("html").send(page(await upstream.text()));
    }
    res.status(upstream.status);
    for (const header of ["content-length", "content-range", "accept-ranges", "etag"]) {
      const value = upstream.headers.get(header);
      // fetch() has unpacked a compressed body, so its length no longer matches.
      if (value && !(header === "content-length" && upstream.headers.get("content-encoding"))) res.set(header, value);
    }
    if (upstream.ok) res.set("Cache-Control", "public, max-age=86400").type(html && !page ? "txt" : type);
    // No telling extension (unpkg.com/@ruffle-rs/ruffle): scripts and styles need their type to run.
    const theirs = upstream.headers.get("content-type") ?? "";
    if (upstream.ok && /octet-stream/.test(res.get("Content-Type")) && /^(text\/css|(text|application)\/(x-)?javascript)\b/i.test(theirs)) res.set("Content-Type", theirs);
    if (!page && /xml/.test(res.get("Content-Type") ?? "")) res.set("Content-Security-Policy", "sandbox");
    if (!upstream.body || req.method === "HEAD") return res.end();
    Readable.fromWeb(upstream.body).on("error", () => res.destroy()).pipe(res);
  } catch {
    if (res.headersSent) res.destroy();
    else res.status(502).end("Could not fetch the file");
  }
}

export function shelfRoute({ fetchImpl = fetch, notFound = (_req, res) => res.sendStatus(404) } = {}) {
  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
    // Pages link across repos (../../seraph/storage/…), so the repo is part of the path.
    const [, name, path] = /^\/([a-z]+)\/([^?]+)/.exec(req.url) ?? [];
    const { repo, commit } = REPOS.get(name) ?? {};
    if (!commit) return notFound(req, res);
    const file = path.endsWith("/") ? path + "index.html" : path;
    const cdn = new URL(`https://cdn.jsdelivr.net/gh/${repo}@${commit}/`);
    const url = new URL(cdn.href + file);
    // Checked after URL parsing, which resolves "..", encoded or not.
    if (!url.href.startsWith(cdn.href)) return res.status(400).end("Invalid path");
    const raw = `https://raw.githubusercontent.com/${repo}/${commit}/${url.href.slice(cdn.href.length)}`;
    return send(req, res, { url, raw, page: fixMovie, fetchImpl, notFound });
  };
}

// The file hosts games load from. public/sw.js and public/pages/embed/index.html hold the same list.
export const GAME_HOSTS = ["cdn.jsdelivr.net", "rawcdn.githack.com", "raw.githack.com", "bbcdn.githack.com", "raw.githubusercontent.com", "cdn.statically.io", "unpkg.com", "cdnjs.cloudflare.com", "code.jquery.com", "ajax.googleapis.com"];

/** The same file on GitHub itself, for the hosts that mirror GitHub. */
function onGitHub({ host, pathname }) {
  if (host.endsWith(".githack.com") && host !== "bbcdn.githack.com") return "https://raw.githubusercontent.com" + pathname; // bbcdn is Bitbucket
  if (host !== "cdn.jsdelivr.net") return;
  const [, user, repo, version, path] = /^\/gh\/([^/]+)\/([^/@]+)(?:@([^/]+))?\/(.+)/.exec(pathname) ?? [];
  return path && `https://raw.githubusercontent.com/${user}/${repo}/${!version || version === "latest" ? "HEAD" : version}/${path}`;
}

/** The files games load from GAME_HOSTS, at /books/cdn/<host>/<path>: the service worker sends those requests here. */
export function cdnRoute({ fetchImpl = fetch } = {}) {
  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
    // Anyone's file can be named here, so nothing may run as a page on Shadow's origin (send() makes HTML
    // text and sandboxes SVG and XML), and other sites can't use this as their CDN.
    if (!["same-origin", undefined].includes(req.headers["sec-fetch-site"])) return res.status(403).end();
    res.set({ "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
    const [, host, path] = /^\/([a-z.]+)(\/[^?]+)/.exec(req.url) ?? [];
    if (!GAME_HOSTS.includes(host)) return res.status(404).end();
    // statically.io answers and then sends nothing for some files; jsDelivr has the same ones.
    const mirrored = host === "cdn.statically.io" && /^\/gh\/([^/]+\/[^/@]+)[@/](.+)/.exec(path);
    const url = new URL(mirrored ? `https://cdn.jsdelivr.net/gh/${mirrored[1]}@${mirrored[2]}` : `https://${host}${path}`);
    return send(req, res, { url, raw: onGitHub(url), fetchImpl, notFound: (_req, out) => out.status(404).end() });
  };
}
