// Relay-only hosts: hostnames that serve nothing but a Wisp tunnel at a secret path, and a decoy
// blog (relay-decoy.mjs) to every other request.
//
// A host is a relay host when a file with its name sits in SHADOW_RELAY_DIR (default
// /var/lib/shadow-relays). The file holds small JSON ({ path, decoy, since, retired }) or nothing.
// Caddy checks the same folder with a `file` matcher (caddyfiles: sites/shadow.caddy) and sends a
// relay host's traffic here instead of short-cutting upgrades to FinalWisp, so adding or removing a
// host never touches Caddy. Changes are picked up within CACHE_MS.
//
// The secret path is never stored: it's an HMAC of the host and its path generation under a key in
// data/relay-path.key (or SHADOW_RELAY_KEY, 64 hex digits). Rotating bumps the generation; retired
// generations keep working until pruned. scripts/wisp-relay.mjs manages the folder.
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDecoy } from "./relay-decoy.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RELAY_DIR = process.env.SHADOW_RELAY_DIR || "/var/lib/shadow-relays";
const KEY_FILE = join(root, "data", "relay-path.key");
const CACHE_MS = 10_000;

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
/** A clean lowercase hostname, or undefined. Accepts URLs and Host headers with a port. */
export const relayHost = (text) => {
  const host = String(text ?? "")
    .trim()
    .toLowerCase()
    .replace(/^wss?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  return HOST.test(host) && !/^[\d.]+$/.test(host) ? host : undefined;
};

let key;
/** The path key: SHADOW_RELAY_KEY, else data/relay-path.key, created once (race-safe across workers). */
export const relayKey = () => {
  if (key) return key;
  if (process.env.SHADOW_RELAY_KEY) return (key = Buffer.from(process.env.SHADOW_RELAY_KEY, "hex"));
  try {
    mkdirSync(dirname(KEY_FILE), { recursive: true });
    writeFileSync(KEY_FILE, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  return (key = Buffer.from(readFileSync(KEY_FILE, "utf8").trim(), "hex"));
};

/** Secret path for a host at a path generation: 16 base64url chars (96 bits), slash on each side. */
export const relayPath = (host, generation = 0, k = relayKey()) =>
  `/${createHmac("sha256", k).update(`path\0${host}\0${generation}`).digest("base64url").slice(0, 16)}/`;

const decoySeed = (host, generation = 0, k = relayKey()) => createHmac("sha256", k).update(`decoy\0${host}\0${generation}`).digest();

/** A relay host's record, or undefined. { path: generation, decoy: generation, since: ms, retired: [generations] } */
export const readRelay = (host, dir = RELAY_DIR) => {
  let text;
  try {
    text = readFileSync(join(dir, host), "utf8");
  } catch {
    return undefined;
  }
  let data = {};
  try {
    data = text.trim() ? JSON.parse(text) : {};
  } catch {}
  return {
    path: Number.isInteger(data.path) ? data.path : 0,
    decoy: Number.isInteger(data.decoy) ? data.decoy : 0,
    since: Number.isFinite(data.since) ? data.since : 0,
    retired: Array.isArray(data.retired) ? data.retired.filter(Number.isInteger) : [],
  };
};

export const listRelays = (dir = RELAY_DIR) => {
  try {
    return readdirSync(dir)
      .filter((h) => relayHost(h) === h)
      .sort();
  } catch {
    return [];
  }
};

export const relayUrl = (host, relay = readRelay(host)) => relay && `wss://${host}${relayPath(host, relay.path)}`;

/**
 * Express middleware plus an upgrade handler for index.js.
 * upgrade(req, socket, head, clientIp) returns true when the request was a relay host's.
 */
export const createRelayHosts = ({ dir = RELAY_DIR, upstream = process.env.SHADOW_RELAY_UPSTREAM || "127.0.0.1:6001" } = {}) => {
  const cache = new Map();
  const lookup = (rawHost) => {
    const host = relayHost(rawHost);
    if (!host) return undefined;
    const hit = cache.get(host);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.entry;
    const relay = readRelay(host, dir);
    let entry;
    if (relay) {
      const old = hit?.entry;
      const sameDecoy = old && old.relay.decoy === relay.decoy && old.relay.since === relay.since;
      entry = {
        host,
        relay,
        paths: new Set([relay.path, ...relay.retired].map((g) => relayPath(host, g))),
        site: sameDecoy ? old.site : buildDecoy(host, decoySeed(host, relay.decoy), relay.since || Date.now()),
      };
    }
    if (cache.size > 50_000) cache.clear();
    cache.set(host, { at: Date.now(), entry });
    return entry;
  };

  const middleware = (req, res, next) => {
    const entry = lookup(req.headers.host);
    if (!entry) return next();
    if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).set("Allow", "GET, HEAD").end();
    let path = req.path;
    if (!path.endsWith("/") && !/\.[a-z]+$/.test(path) && entry.site.pages.has(path + "/")) return res.redirect(301, path + "/");
    const page = entry.site.pages.get(path);
    res.set({
      "Content-Type": (page ?? entry.site.notFound).type,
      "Cache-Control": page ? "public, max-age=3600" : "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.status(page ? 200 : 404).send((page ?? entry.site.notFound).body);
  };

  const [upHost, upPort] = upstream.includes(":") ? [upstream.slice(0, upstream.lastIndexOf(":")), Number(upstream.slice(upstream.lastIndexOf(":") + 1))] : [upstream, 80];

  // Hand the upgrade to the Wisp server at "/", as Caddy's shadow_routes does for Shadow's own path.
  const tunnel = (req, socket, head, clientIp) => {
    const up = net.connect(upPort, upHost);
    const lines = [`GET / HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      if (/^(x-real-ip|x-forwarded-for)$/i.test(name)) continue;
      lines.push(`${name}: ${req.rawHeaders[i + 1]}`);
    }
    if (clientIp) lines.push(`X-Real-IP: ${clientIp}`, `X-Forwarded-For: ${clientIp}`);
    const close = () => {
      socket.destroy();
      up.destroy();
    };
    up.once("connect", () => {
      up.write(lines.join("\r\n") + "\r\n\r\n");
      if (head?.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on("error", close);
    socket.on("error", close);
    socket.on("close", () => up.destroy());
    up.on("close", () => socket.destroy());
  };

  // admit(socket, req) is the caller's per-client limit: false refuses the tunnel.
  const upgrade = (req, socket, head, clientIp, admit = () => true) => {
    const entry = lookup(req.headers.host);
    if (!entry) return false;
    const path = (req.url ?? "").split("?")[0];
    if (entry.paths.has(path) && /^websocket$/i.test(req.headers.upgrade ?? "")) {
      if (admit(socket, req)) tunnel(req, socket, head, clientIp);
      else socket.destroy();
    }
    else socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return true;
  };

  return { middleware, upgrade, lookup };
};
