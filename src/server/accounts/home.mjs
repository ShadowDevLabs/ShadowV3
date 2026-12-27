// Home relay: a member's own computer as their exit to the internet (shadow://relay).
//
// The home app (home-relay/app) runs on that computer and stays linked to the broker (home-relay/broker),
// which gives the member a FinalWisp of their own whose upstream is that computer. This file decides who
// may do what: it hands out setup codes, remembers computers, and answers the broker's questions.
//
// On when SHADOW_HOME_KEY is set, the same key the broker has. README: "Home relay".
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { request } from "node:http";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const CODE_TTL = 24 * 3600_000; // long enough to take the link home
const MAX_COMPUTERS = 5;
const MAX_CODES = 20; // the page makes one each visit, and an earlier link may be on its way home
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const PLATFORMS = ["windows", "darwin", "linux"];
const TARGETS = new Set(["windows-amd64", "darwin-arm64", "darwin-amd64", "linux-amd64", "linux-arm64"]);

const digest = (value) => createHash("sha256").update(value).digest("base64url");
const newCode = () => Array.from(randomBytes(10), (b) => BASE32[b & 31]).join("");
const isCode = (value) => typeof value === "string" && /^[a-z2-7]{10}$/.test(value);
const isKey = (value) => typeof value === "string" && /^[\w-]{43}$/.test(value);
const bearer = (req) => req.headers.authorization?.replace(/^Bearer /, "");

export function cleanName(value) {
  if (typeof value !== "string") return "";
  const visible = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ").replace(/\s+/g, " ").trim();
  return Array.from(visible).slice(0, 40).join("").trim();
}

/** Where the broker listens: SHADOW_HOME_BROKER, always on this machine or a private network. */
export const brokerAddress = (env = process.env) => new URL(env.SHADOW_HOME_BROKER || "http://127.0.0.1:6002");

/** Hands a WebSocket upgrade to the broker, for servers whose Caddy doesn't send it there directly. */
export function pipeToBroker(req, socket, head, path, ip, env = process.env) {
  const { hostname, port } = brokerAddress(env);
  const headers = { ...req.headers, "x-real-ip": ip, "x-forwarded-for": ip };
  const out = request({ hostname, port, path, method: "GET", headers, setHost: false });
  const refuse = (status = "502 Bad Gateway") => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  out.setTimeout(20_000, () => out.destroy(new Error("timed out")));
  socket.on("error", () => out.destroy());
  socket.on("close", () => out.destroy());
  out.on("error", () => (socket.writable && !socket.bytesWritten ? refuse() : socket.destroy()));
  out.on("response", (res) => {
    res.resume();
    refuse(`${res.statusCode} ${res.statusMessage}`);
  });
  out.on("upgrade", (res, upstream, first) => {
    out.setTimeout(0);
    upstream.setTimeout(0);
    socket.setTimeout(0);
    upstream.setNoDelay(true);
    socket.setNoDelay(true);
    let head101 = `HTTP/1.1 101 ${res.statusMessage}\r\n`;
    for (let i = 0; i < res.rawHeaders.length; i += 2) head101 += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
    socket.write(head101 + "\r\n");
    if (first.length) socket.write(first);
    if (head.length) upstream.write(head);
    upstream.on("error", () => socket.destroy()).on("close", () => socket.destroy());
    socket.on("error", () => upstream.destroy()).on("close", () => upstream.destroy());
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  out.end();
}

/**
 * `session(req)`: the member signed in on a mirror; `approved`/`isCdn`: accounts' mirror checks;
 * `pathFor(host)`: where that mirror's tabs open their tunnel.
 */
export function createHome({ express, db, env, primary, limit, fail, member, session, approved, isCdn, pathFor, brokerFetch = fetch }) {
  const secret = env.SHADOW_HOME_KEY;
  if (!secret) return null;
  if (secret.length < 32) throw Error("SHADOW_HOME_KEY must be at least 32 characters");
  const now = Date.now;
  const sql = (text) => db.prepare(text);
  db.exec(`CREATE TABLE IF NOT EXISTS home_relays(
      id TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL, platform TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER);
    CREATE INDEX IF NOT EXISTS home_relays_owner ON home_relays(uid);
    CREATE TABLE IF NOT EXISTS home_prefs(
      uid INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, enabled INTEGER NOT NULL DEFAULT 0,
      strict INTEGER NOT NULL DEFAULT 0, relay TEXT);
    CREATE TABLE IF NOT EXISTS home_codes(
      key TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, state TEXT NOT NULL,
      relay TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL);`);

  const nameOf = (uid) => sql("SELECT name FROM users WHERE id=?").get(uid)?.name;
  const owned = (uid) => sql("SELECT * FROM home_relays WHERE uid=? ORDER BY created").all(uid);
  const prefsOf = (uid) => sql("SELECT * FROM home_prefs WHERE uid=?").get(uid) ?? { uid, enabled: 0, strict: 0, relay: null };
  const savePrefs = (p) =>
    sql(`INSERT INTO home_prefs(uid,enabled,strict,relay) VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE
      SET enabled=excluded.enabled, strict=excluded.strict, relay=excluded.relay`).run(p.uid, p.enabled, p.strict, p.relay);
  const mine = (uid, id) => {
    const row = typeof id === "string" && sql("SELECT * FROM home_relays WHERE id=? AND uid=?").get(id, uid);
    if (!row) fail(404, "That computer is no longer in your account.");
    return row;
  };
  const allowed = async (uid) => !!(await member(uid)).permissions.homeRelay;
  async function requirePerk(uid) {
    if (!(await allowed(uid))) fail(403, "Your account can't use a home relay right now.");
  }

  // ---- the broker
  const broker = (path, options = {}) =>
    brokerFetch(new URL(path, brokerAddress(env)), {
      ...options,
      headers: { authorization: "Bearer " + secret, ...options.headers },
      redirect: "error",
      signal: options.signal ?? AbortSignal.timeout(3000),
    });
  /** The member's connected computers by id, or null when the broker can't be reached. */
  async function online(uid) {
    try {
      const res = await broker("/state/" + uid);
      if (!res.ok) throw Error("status " + res.status);
      return new Map((await res.json()).map((c) => [c.id, c]));
    } catch (err) {
      console.error("[home relay] broker:", err.message);
      return null;
    }
  }
  /** Ends a computer's tunnels (and its link). The broker finds out by itself within minutes if this fails. */
  const drop = (id, unlink = false) =>
    broker("/drop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, unlink }) })
      .then((r) => r.body?.cancel())
      .catch((err) => console.error("[home relay] drop:", err.message));

  async function forget(row) {
    sql("DELETE FROM home_relays WHERE id=?").run(row.id);
    const prefs = prefsOf(row.uid);
    if (prefs.relay === row.id) {
      const next = owned(row.uid)[0]?.id ?? null;
      savePrefs({ ...prefs, relay: next, enabled: next ? prefs.enabled : 0 });
    }
    await drop(row.id, true);
  }

  async function describe(uid, host) {
    const prefs = prefsOf(uid);
    const rows = owned(uid);
    const [ok, links] = await Promise.all([allowed(uid), rows.length ? online(uid) : new Map()]);
    return {
      signedIn: true, allowed: ok, reachable: !!links, max: MAX_COMPUTERS,
      on: ok && !!prefs.enabled && !!prefs.relay, strict: !!prefs.strict, relay: prefs.relay,
      ready: ok && !!links?.has(prefs.relay), path: pathFor(host),
      computers: rows.map((r) => {
        const link = links?.get(r.id);
        return { id: r.id, name: r.name, platform: r.platform, online: !!link, address: link?.ip || null, seen: link ? now() : r.seen };
      }),
    };
  }

  const timer = setInterval(() => sql("DELETE FROM home_codes WHERE expires<=?").run(now()), 600_000).unref();

  // ---- the login site: what the new computer opens, downloads and calls
  const codeOf = (raw) => isCode(raw) && sql("SELECT * FROM home_codes WHERE key=? AND expires>?").get(digest(raw), now());
  const EXPIRED = "This link has expired or was already used. Choose Add a computer at shadow://relay to get a new one.";
  const asset = (name) => fileURLToPath(new URL(name, import.meta.url));
  const html = (title, body) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/home/page.css"></head><body><main>${body}</main></body></html>`;
  const installCommand = (code) => `curl -fsSL ${primary}/home/install/${code} | sh`;

  function open(router) {
    router.get("/home/page.css", (_req, res) => res.sendFile(asset("home.css")));
    // The short link: for a computer other than the one Shadow is open on.
    router.get("/home/:code", (req, res, next) => {
      if (req.params.code === "claim") return next();
      limit("home-code:" + req.ip, 60);
      const code = req.params.code.toLowerCase();
      const row = codeOf(code);
      if (!row || row.state !== "waiting") return res.status(410).type("html").send(html("Link expired", `<h1>Link expired</h1><p>${EXPIRED}</p>`));
      res.type("html").send(html("Set up this computer",
        `<h1>Use this computer as your relay</h1>
        <p>Shadow will browse through this computer's internet connection whenever it's on. Do this on the computer you want to use, not on a school or work one.</p>
        <h2>Windows</h2><p><a class="go" href="/home/app/${code}/windows-amd64">Download for Windows</a></p>
        <p class="hint">Open the file and choose Yes. If Windows says it protected your PC, choose More info, then Run anyway.</p>
        <h2>Mac or Linux</h2><p>Paste this into Terminal:</p><pre>${installCommand(code)}</pre>`));
    });
    router.get("/home/app/:code/:target", async (req, res) => {
      limit("home-code:" + req.ip, 60);
      const { target } = req.params;
      const code = req.params.code.toLowerCase();
      if (!TARGETS.has(target)) return res.sendStatus(404);
      if (codeOf(code)?.state !== "waiting") return res.status(410).type("text").send(EXPIRED);
      const got = await broker("/app/" + target, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
      if (!got?.ok) return res.status(503).type("text").send("The download isn't available right now. Try again in a minute.");
      res.set("Cache-Control", "no-store, no-transform"); // no-transform: compressing it hides the download's size
      res.set("Content-Type", target.startsWith("windows") ? "application/vnd.microsoft.portable-executable" : "application/octet-stream");
      if (got.headers.get("content-length")) res.set("Content-Length", got.headers.get("content-length"));
      // The code travels in the name, so the app knows whose computer this is without anyone typing it.
      res.set("Content-Disposition", `attachment; filename="ShadowRelay-${code}${target.startsWith("windows") ? ".exe" : ""}"`);
      Readable.fromWeb(got.body).on("error", () => res.destroy()).pipe(res);
    });
    router.get("/home/install/:code", (req, res) => {
      limit("home-code:" + req.ip, 60);
      const code = req.params.code.toLowerCase();
      if (codeOf(code)?.state !== "waiting") return res.status(410).type("text").send(EXPIRED);
      res.type("text").send(`#!/bin/sh
# Shadow Relay: https://github.com/ShadowDevLabs/ShadowV3 (home-relay/app)
set -eu
case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo "This works on macOS and Linux." >&2; exit 1 ;; esac
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=amd64 ;; *) echo "This computer's processor isn't supported." >&2; exit 1 ;; esac
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
echo "Downloading Shadow Relay..."
curl -fsSL "${primary}/home/app/${code}/$os-$arch" -o "$dir/shadow-relay"
chmod 700 "$dir/shadow-relay"
"$dir/shadow-relay" link ${code} "$@"
`);
    });
    // The app: whose computer will this be? Then, once someone there agrees, its own key.
    router.get("/home/claim", async (req, res) => {
      limit("home-code:" + req.ip, 60);
      const row = codeOf(bearer(req));
      if (row?.state !== "waiting") fail(410, EXPIRED);
      await requirePerk(row.uid);
      res.json({ account: nameOf(row.uid) });
    });
    const json = express.json({ limit: "4kb" });
    router.post("/home/claim", json, async (req, res) => {
      limit("home-code:" + req.ip, 60);
      const code = bearer(req);
      const row = codeOf(code);
      if (row?.state !== "waiting") fail(410, EXPIRED);
      await requirePerk(row.uid);
      if (owned(row.uid).length >= MAX_COMPUTERS) fail(409, `Your account already has ${MAX_COMPUTERS} computers. Remove one at shadow://relay first.`);
      const id = randomBytes(12).toString("hex");
      const key = randomBytes(32).toString("base64url");
      const platform = PLATFORMS.includes(req.body?.platform) ? req.body.platform : "linux";
      // One write decides who gets the code, even across workers.
      if (!sql("UPDATE home_codes SET state='joined', relay=? WHERE key=? AND state='waiting'").run(id, digest(code)).changes) fail(410, EXPIRED);
      sql("INSERT INTO home_relays(id,uid,key,name,platform,created) VALUES(?,?,?,?,?,?)").run(
        id, row.uid, digest(key), cleanName(req.body?.name) || "My computer", platform, now());
      // Adding a computer means wanting to use it: on, and through this one.
      savePrefs({ ...prefsOf(row.uid), enabled: 1, relay: id });
      res.json({ key, account: nameOf(row.uid) });
    });
    router.post("/home/bye", json, async (req, res) => {
      const key = bearer(req);
      const row = isKey(key) && sql("SELECT * FROM home_relays WHERE key=?").get(digest(key));
      if (row) await forget(row);
      res.json({});
    });
  }

  // ---- mirrors: the shadow://relay page and the shell, with the mirror's member cookie
  function routes(router, { sameOrigin }) {
    const ours = (req, res, next) => {
      if (!sameOrigin(req)) return res.sendStatus(403);
      if (req.method === "POST" && !req.is("application/json")) return res.sendStatus(403);
      req.member = session(req);
      next();
    };
    const signedIn = [ours, express.json({ limit: "4kb" }), (req, res, next) => (req.member ? next() : res.status(401).json({ error: "Please sign in." }))];
    const reply = async (req, res) => res.json(await describe(req.member.uid, req.hostname));

    router.get("/home", ours, (req, res) => (req.member ? reply(req, res) : res.json({ signedIn: false })));
    router.post("/home/add", ...signedIn, async (req, res) => {
      const { uid } = req.member;
      limit("home-add:" + uid, 20);
      await requirePerk(uid);
      if (owned(uid).length >= MAX_COMPUTERS) fail(409, `You can add up to ${MAX_COMPUTERS} computers. Remove one first.`);
      const code = newCode();
      sql("INSERT INTO home_codes(key,uid,state,created,expires) VALUES(?,?,'waiting',?,?)").run(digest(code), uid, now(), now() + CODE_TTL);
      sql("DELETE FROM home_codes WHERE uid=? AND key NOT IN (SELECT key FROM home_codes WHERE uid=? ORDER BY created DESC, rowid DESC LIMIT ?)").run(uid, uid, MAX_CODES);
      res.json({ code, link: `${primary}/home/${code}`, download: `${primary}/home/app/${code}/windows-amd64`, command: installCommand(code) });
    });
    router.post("/home/added", ...signedIn, (req, res) => {
      const row = codeOf(req.body?.code);
      if (!row || row.uid !== req.member.uid) return res.json({ state: "expired" });
      res.json({ state: row.state, relay: row.relay });
    });
    router.post("/home/set", ...signedIn, async (req, res) => {
      const { uid } = req.member;
      const { on, strict, relay } = req.body;
      const before = prefsOf(uid);
      const next = { ...before };
      if (relay !== undefined) next.relay = mine(uid, relay).id;
      if (typeof strict === "boolean") next.strict = Number(strict);
      if (typeof on === "boolean") {
        if (on && !next.relay) fail(409, "Add a computer first.");
        if (on) await requirePerk(uid);
        next.enabled = Number(on);
      }
      savePrefs(next);
      if (before.relay && (before.relay !== next.relay || (before.enabled && !next.enabled))) await drop(before.relay);
      await reply(req, res);
    });
    router.post("/home/rename", ...signedIn, async (req, res) => {
      const row = mine(req.member.uid, req.body?.id);
      const name = cleanName(req.body?.name);
      if (!name) fail(400, "Give this computer a name.");
      sql("UPDATE home_relays SET name=? WHERE id=?").run(name, row.id);
      await reply(req, res);
    });
    router.post("/home/remove", ...signedIn, async (req, res) => {
      await forget(mine(req.member.uid, req.body?.id));
      await reply(req, res);
    });
  }

  // ---- the broker's questions, at /v1/api/home-broker
  const questions = express.Router();
  questions.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const given = Buffer.from(String(req.headers.authorization ?? ""));
    const want = Buffer.from("Bearer " + secret);
    // Caddy adds X-Forwarded-For to everything from outside; the broker sends none.
    if (req.headers["x-forwarded-for"] || given.length !== want.length || !timingSafeEqual(given, want)) return res.sendStatus(404);
    next();
  }, express.json({ limit: "64kb" }));
  questions.post("/link", async (req, res) => {
    const key = req.body?.key;
    const row = isKey(key) && sql("SELECT * FROM home_relays WHERE key=?").get(digest(key));
    if (!row) return res.sendStatus(410);
    if (!(await allowed(row.uid))) return res.sendStatus(403);
    sql("UPDATE home_relays SET seen=? WHERE id=?").run(now(), row.id);
    res.json({ id: row.id, uid: row.uid });
  });
  questions.post("/tunnel", async (req, res) => {
    const { host, origin, cookie } = req.body ?? {};
    if (typeof host !== "string" || typeof origin !== "string" || typeof cookie !== "string") return res.sendStatus(403);
    // Only Shadow's own pages: this mirror, or the CDN name the browser knows it by.
    let from;
    try {
      from = new URL(origin);
    } catch {
      return res.sendStatus(403);
    }
    if (!(await approved("https://" + host)) || (from.host !== host && !isCdn(from.origin))) return res.sendStatus(403);
    const login = session({ headers: { host, cookie } });
    if (!login) return res.sendStatus(401);
    const prefs = prefsOf(login.uid);
    if (!prefs.enabled || !prefs.relay) return res.sendStatus(409);
    if (!(await allowed(login.uid))) return res.sendStatus(403);
    res.json({ id: prefs.relay, uid: login.uid });
  });
  questions.use((err, _req, res, _next) => {
    console.error("[home relay]", err);
    res.sendStatus(500);
  });

  return { open, routes, questions, close: () => clearInterval(timer) };
}
