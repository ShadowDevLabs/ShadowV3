// The ad network's loader script (RevIQ: js.rev.iq/<site>), served from Shadow's own domain at a
// seeded path (obfuscation.mjs libPath(), announced in /v1/api/config as "lib"), so blocklists that
// match the network's domain don't catch it. Approved by RevIQ.
//
// Only the script moves. The loader also fetch()es its own URL to read the visitor's IP and country
// from headers RevIQ's edge adds (CR-Connecting-IP, CR-IPCountry); that request (Sec-Fetch-Dest:
// empty, unlike the script load) is redirected to RevIQ, which answers it as usual (it allows any
// origin and exposes its headers). So the network sees the same visitor data as before.
//
// The script is fetched from upstream every 5 minutes (conditional on its ETag), kept compressed in
// memory and on disk for restarts; if upstream is down the last copy keeps being served, and with no
// copy at all requests are redirected to upstream.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);

export function createAdLoader({ upstream, cacheFile, refreshMs = 300_000, fetchImpl = fetch, log = console } = {}) {
  if (!upstream) return null;
  let state = null; // { body, br, gz, etag, at }

  const store = async (body, etag) => {
    const [br, gz] = await Promise.all([
      brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }),
      gzip(body, { level: 9 }),
    ]);
    state = { body, br, gz, etag: etag || `"${Buffer.from(String(body.length)).toString("hex")}-${Date.now()}"`, at: Date.now() };
  };

  if (cacheFile) {
    try {
      const saved = JSON.parse(readFileSync(cacheFile, "utf8"));
      store(Buffer.from(saved.body, "base64"), saved.etag).catch(() => {});
    } catch {}
  }

  async function refresh() {
    try {
      const res = await fetchImpl(upstream, {
        headers: state?.etag ? { "If-None-Match": state.etag } : {},
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 304) return void (state.at = Date.now());
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length < 1000 || body.length > 8_000_000) throw Error(`unexpected size ${body.length}`);
      await store(body, res.headers.get("etag"));
      if (cacheFile) {
        mkdirSync(dirname(cacheFile), { recursive: true });
        writeFileSync(cacheFile + ".tmp", JSON.stringify({ etag: state.etag, body: body.toString("base64") }));
        renameSync(cacheFile + ".tmp", cacheFile);
      }
    } catch (err) {
      log.warn(`[ad-loader] ${upstream}: ${err.message}${state ? "; serving the copy from " + new Date(state.at).toISOString() : ""}`);
    }
  }
  const ready = refresh();
  setInterval(refresh, refreshMs).unref();

  function handle(req, res) {
    // The loader's own geo request, or no copy yet: to the network, which answers with the visitor's data.
    if (req.get("Sec-Fetch-Dest") === "empty" || !state) {
      res.set("Cache-Control", "no-store");
      return res.redirect(302, upstream);
    }
    // Two different answers from one URL: the browser cache must not give the script to the geo fetch.
    res.set({ "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "public, max-age=300", ETag: state.etag, Vary: "Accept-Encoding, Sec-Fetch-Dest" });
    if (req.get("If-None-Match") === state.etag) return res.status(304).end();
    const accept = req.get("Accept-Encoding") || "";
    if (/\bbr\b/.test(accept)) return res.set("Content-Encoding", "br").send(state.br);
    if (/\bgzip\b/.test(accept)) return res.set("Content-Encoding", "gzip").send(state.gz);
    res.send(state.body);
  }

  return { handle, ready, refresh, get cached() { return state && { bytes: state.body.length, etag: state.etag, at: state.at }; } };
}
