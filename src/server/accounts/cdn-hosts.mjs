// Mirrors served through a CDN (Bunny pull zones). Their DNS points at the CDN, not this server, so
// the TLS registry on :5555 never approves them; accounts read this list as a second allow source.
//
// POST   /v1/api/cdn-hosts   {"hosts": ["a.b-cdn.net", "https://b.example.com/x"]}  adds hosts
// DELETE /v1/api/cdn-hosts   same body                                            removes hosts
// GET    /v1/api/cdn-hosts                                                       lists hosts
// Each needs "Authorization: Bearer $SHADOW_CDN_KEY" (or an X-Api-Key header).
import express from "express";
import { createHash, timingSafeEqual } from "node:crypto";

const MAX_PER_REQUEST = 500;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$`);

/** A bare hostname from a hostname or URL, or undefined if it isn't one. Ports and IPs are refused. */
export function cdnHostname(value) {
  if (typeof value !== "string") return;
  let text = value.trim().toLowerCase();
  if (!text || text.length > 2048) return;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = "https://" + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.port || url.username || url.password) return;
  const host = url.hostname.replace(/\.$/, "");
  return HOSTNAME.test(host) ? host : undefined;
}

export function cdnHostStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS cdn_hosts(host TEXT PRIMARY KEY, added INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '')`);
  const has = db.prepare("SELECT 1 FROM cdn_hosts WHERE host=?");
  const insert = db.prepare("INSERT INTO cdn_hosts(host, added, note) VALUES(?,?,?) ON CONFLICT(host) DO NOTHING");
  const remove = db.prepare("DELETE FROM cdn_hosts WHERE host=?");
  const all = db.prepare("SELECT host, added, note FROM cdn_hosts ORDER BY added DESC, host");
  return {
    has: (hostname) => !!hostname && !!has.get(String(hostname).toLowerCase()),
    add(hosts, note = "") {
      const added = [];
      const existing = [];
      const at = Date.now();
      for (const host of hosts) (insert.run(host, at, note).changes ? added : existing).push(host);
      return { added, existing };
    },
    remove(hosts) {
      const removed = [];
      const missing = [];
      for (const host of hosts) (remove.run(host).changes ? removed : missing).push(host);
      return { removed, missing };
    },
    list: () => all.all().map((r) => ({ host: r.host, added: new Date(r.added).toISOString(), note: r.note })),
  };
}

const digest = (s) => createHash("sha256").update(String(s)).digest();
const sameKey = (given, key) => !!given && timingSafeEqual(digest(given), digest(key));

export function cdnHostRouter(store, key = process.env.SHADOW_CDN_KEY) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!key) return res.status(503).json({ error: "SHADOW_CDN_KEY is not set on this server." });
    const bearer = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "")?.[1];
    if (!sameKey(bearer || req.get("x-api-key"), key)) return res.status(401).json({ error: "Bad or missing API key." });
    next();
  });
  router.use(express.json({ limit: "256kb" }));
  // {"hosts": [...]}, {"host": "..."} or {"url": "..."}; hosts may be bare hostnames or URLs.
  const parse = (req, res) => {
    const b = req.body ?? {};
    const raw = Array.isArray(b.hosts) ? b.hosts : [b.host ?? b.url].filter((x) => x !== undefined);
    if (!raw.length) return void res.status(400).json({ error: 'Send {"hosts": ["a.b-cdn.net", ...]}.' });
    if (raw.length > MAX_PER_REQUEST) return void res.status(413).json({ error: `At most ${MAX_PER_REQUEST} hosts per request.` });
    const hosts = new Set();
    const invalid = [];
    for (const value of raw) {
      const host = cdnHostname(value);
      host ? hosts.add(host) : invalid.push(value);
    }
    return { hosts: [...hosts], invalid };
  };
  router.get("/", (_req, res) => res.json({ hosts: store.list() }));
  router.post("/", (req, res) => {
    const parsed = parse(req, res);
    if (!parsed) return;
    const note = typeof req.body.note === "string" ? req.body.note.slice(0, 200) : "";
    res.status(parsed.hosts.length ? 200 : 400).json({ ...store.add(parsed.hosts, note), invalid: parsed.invalid });
  });
  router.delete("/", (req, res) => {
    const parsed = parse(req, res);
    if (!parsed) return;
    res.json({ ...store.remove(parsed.hosts), invalid: parsed.invalid });
  });
  return router;
}
