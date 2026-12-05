// Site icons for Shadow's own UI (tab strip, new tab shortcuts, history, palette), fetched once
// on the server and cached. Pages used to load them from google.com directly: half a second
// each, blocked outright by some school filters, and a list of every site the user opened sent
// to Google from their browser.
//
//   GET /v1/api/favicon?host=example.com&sz=32
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { clientKey, createLimiter } from "./ratelimit.js";

const SIZES = new Set([16, 24, 32, 48, 64]);
const HOST = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)*[a-z0-9-]{1,63}$/i;
const DAY = 86_400_000;
// Raster only: an SVG is a document that can run script, and these are served from Shadow's own origin.
const IMAGE = /^image\/(png|x-icon|vnd\.microsoft\.icon|jpeg|gif|webp|avif|bmp)\b/i;

// Abuse limits: every made-up host name costs Google a lookup and this server a file, so a client gets
// a limited number of lookups a minute (icons already cached are free), and the disk cache stops
// growing at maxFiles (memory still caches; files older than a week get refreshed in place).
export function faviconRoute({ dir, fetchImpl = fetch, maxMemory = 3000, maxFiles = 50_000, lookupsPerMinute = 120 } = {}) {
  if (dir) mkdirSync(dir, { recursive: true });
  let files = dir ? readdirSync(dir).length : 0;
  const lookups = createLimiter(lookupsPerMinute);
  const memory = new Map(); // key -> {type, body, at} (insertion order = age)
  const pending = new Map();
  const remember = (key, value) => {
    memory.delete(key);
    memory.set(key, value);
    if (memory.size > maxMemory) memory.delete(memory.keys().next().value);
  };
  async function load(host, size, client) {
    const key = `${host}@${size}`;
    const hit = memory.get(key);
    if (hit && Date.now() - hit.at < 7 * DAY) return hit;
    const file = dir && join(dir, createHash("sha256").update(key).digest("hex").slice(0, 32));
    if (file && existsSync(file) && Date.now() - statSync(file).mtimeMs < 7 * DAY) {
      const raw = readFileSync(file);
      const split = raw.indexOf(0x0a);
      const value = { type: raw.subarray(0, split).toString(), body: raw.subarray(split + 1), at: statSync(file).mtimeMs };
      remember(key, value);
      return value;
    }
    if (!pending.has(key)) {
      if (!lookups.take(client)) return null;
      pending.set(key, (async () => {
        try {
          const r = await fetchImpl(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=${size}`, { signal: AbortSignal.timeout(6000) });
          // Google answers 404 with its default globe for unknown sites; keep that too (it's an icon).
          const body = Buffer.from(await r.arrayBuffer());
          const type = r.headers.get("content-type") || "image/png";
          if (!IMAGE.test(type) || !body.length || body.length > 256 * 1024) return null;
          const value = { type, body, at: Date.now() };
          remember(key, value);
          const fresh = file && !existsSync(file);
          if (file && (!fresh || files < maxFiles)) {
            try {
              writeFileSync(file, Buffer.concat([Buffer.from(type + "\n"), body]));
              if (fresh) files++;
            } catch {}
          }
          return value;
        } catch {
          return null;
        } finally {
          pending.delete(key);
        }
      })());
    }
    return pending.get(key);
  }
  return async (req, res) => {
    const host = String(req.query.host ?? "").toLowerCase().replace(/^www\./, "");
    const size = Number(req.query.sz ?? 32);
    if (!HOST.test(host) || !SIZES.has(size)) return res.status(400).end();
    const icon = await load(host, size, clientKey(req.ip));
    if (!icon) return res.status(404).set("Cache-Control", "public, max-age=3600").end();
    res.set({ "Content-Type": icon.type, "Cache-Control": "public, max-age=604800, stale-while-revalidate=604800", "X-Content-Type-Options": "nosniff" }).send(icon.body);
  };
}
