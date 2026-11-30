import express from "express";
import cookieParser from "cookie-parser";
import { createHash, randomBytes, timingSafeEqual, argon2 } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const derive = promisify(argon2);
const token = () => randomBytes(32).toString("base64url");
const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const day = 86400_000;
const api = "/v1/api/account";
const cookie = { httpOnly: true, secure: true, sameSite: "lax", path: "/" };
const challengeCookie = "__Host-shadow-challenge";
const shellCookie = "__Host-shadow-member";
const validToken = (value) =>
  typeof value === "string" && /^[\w-]{43}$/.test(value);
const asset = (name) => fileURLToPath(new URL(name, import.meta.url));
function origin(value) {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.origin !== value)
    throw Error("Account origins must be exact HTTPS origins");
  return u.origin;
}
function fail(status, message) {
  throw Object.assign(new Error(message), { publicStatus: status });
}
function passwordHash(password, nonce) {
  return derive("argon2id", {
    message: password,
    nonce,
    memory: 65536,
    passes: 3,
    parallelism: 1,
    tagLength: 32,
  });
}

export function accounts(env = process.env, discordFetch = fetch) {
  const primary = origin(env.SHADOW_ACCOUNT_ORIGIN);
  const mirrors = new Set(
    (env.SHADOW_ACCOUNT_MIRRORS || "")
      .split(",")
      .filter(Boolean)
      .map((s) => origin(s.trim())),
  );
  if (!mirrors.size)
    throw Error("SHADOW_ACCOUNT_MIRRORS needs at least one mirror");
  const loginOrigins = new Set([primary]);
  const fallback = (mirror) => {
    const url = new URL(mirror);
    url.port = env.SHADOW_ACCOUNT_PORT || "8443";
    return url.origin;
  };
  for (const mirror of mirrors) loginOrigins.add(fallback(mirror));
  if ([...mirrors].some((m) => loginOrigins.has(m)))
    throw Error("Account and proxy origins must be separate");
  const roles = new Set(
    (env.DISCORD_PREMIUM_ROLE_IDS || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );
  const discord = Boolean(
    env.DISCORD_CLIENT_ID &&
    env.DISCORD_CLIENT_SECRET &&
    env.DISCORD_BOT_TOKEN &&
    env.DISCORD_GUILD_ID,
  );
  const path = resolve(env.SHADOW_ACCOUNT_DB || "data/accounts/shadow.sqlite");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL,
      discord TEXT UNIQUE, premium INTEGER DEFAULT 0, boost INTEGER DEFAULT 0, checked INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS tickets(key TEXT PRIMARY KEY, kind TEXT NOT NULL, uid INTEGER REFERENCES users(id), site TEXT NOT NULL,
      binding TEXT, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS tickets_expiry ON tickets(expires);
    CREATE TABLE IF NOT EXISTS throttle(key TEXT PRIMARY KEY, hits INTEGER NOT NULL, until INTEGER NOT NULL);`);
  const sql = (s) => db.prepare(s);
  const now = Date.now;
  function issue(kind, uid, site, binding, ttl, parent = null) {
    const raw = token();
    const result = sql(`INSERT INTO tickets SELECT ?,?,?,?,?,?
      WHERE ? IS NULL OR EXISTS (SELECT 1 FROM tickets WHERE key=? AND expires>?)`).run(
      digest(raw),
      kind,
      uid,
      site,
      binding,
      now() + ttl,
      parent,
      parent,
      now(),
    );
    if (!result.changes) fail(401, "Please sign in again.");
    return raw;
  }
  function read(raw, kind, site) {
    if (!validToken(raw)) return;
    return sql(
      "SELECT * FROM tickets WHERE key=? AND kind=? AND site=? AND expires>?",
    ).get(digest(raw), kind, site, now());
  }
  function limit(key, max) {
    const { hits } =
      sql(`INSERT INTO throttle VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET
      hits=CASE WHEN until<=? THEN 1 ELSE hits+1 END, until=CASE WHEN until<=? THEN excluded.until ELSE until END RETURNING hits`).get(
        digest(key),
        now() + 600_000,
        now(),
        now(),
      );
    if (hits > max) fail(429, "Too many attempts. Try again in ten minutes.");
  }
  const timer = setInterval(() => {
    sql("DELETE FROM tickets WHERE expires<=?").run(now());
    sql("DELETE FROM throttle WHERE until<=?").run(now());
  }, 600_000).unref();
  async function member(uid) {
    let user = sql(
      "SELECT discord,premium,boost,checked FROM users WHERE id=?",
    ).get(uid);
    if (discord && user.discord && now() - user.checked >= 300_000) {
      // Reserve this refresh across workers. Expired privileges are denied while checking.
      const claimed = sql(
        "UPDATE users SET checked=?,premium=0,boost=0 WHERE id=? AND discord=? AND checked=?",
      ).run(now() - 270_000, uid, user.discord, user.checked);
      if (claimed.changes) {
        const r = await discordFetch(
          "https://discord.com/api/v10/guilds/" +
            env.DISCORD_GUILD_ID +
            "/members/" +
            user.discord,
          {
            headers: { Authorization: "Bot " + env.DISCORD_BOT_TOKEN },
            signal: AbortSignal.timeout(5000),
          },
        ).catch(() => null);
        if (r?.ok || r?.status === 404) {
          const m = r.ok ? await r.json() : {};
          sql(
            "UPDATE users SET premium=?,boost=?,checked=? WHERE id=? AND discord=?",
          ).run(
            Number((m.roles || []).some((id) => roles.has(id))),
            Number(Boolean(m.premium_since)),
            now(),
            uid,
            user.discord,
          );
        }
      }
      user = sql(
        "SELECT discord,premium,boost,checked FROM users WHERE id=?",
      ).get(uid);
    }
    return {
      linked: !!user.discord,
      premium: discord && !!user.premium,
      booster: discord && !!user.boost,
      discordEnabled: discord,
    };
  }
  const auth = express.Router();
  auth.use((_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    next();
  });
  auth.get("/available", (_req, res) =>
    res.set("Access-Control-Allow-Origin", "*").send("shadow-accounts"),
  );
  auth.get(["/", "/discord/callback"], (_req, res) =>
    res.sendFile(asset("account.html")),
  );
  for (const file of ["account.js", "account.css"])
    auth.get("/" + file, (_req, res) => res.sendFile(asset(file)));
  auth.use(
    (req, res, next) =>
      req.method === "POST" &&
      req.headers.origin === req.accountOrigin &&
      req.is("application/json")
        ? next()
        : res.sendStatus(403),
    express.json({ limit: "4kb" }),
  );
  let hashing = 0;
  auth.post(["/register", "/login"], async (req, res) => {
    const { name, password } = req.body;
    if (
      typeof name !== "string" ||
      !/^[a-z0-9_]{3,32}$/i.test(name) ||
      typeof password !== "string" ||
      !password.length ||
      Buffer.byteLength(password) > 1024
    )
      fail(
        400,
        "Use a 3–32 character username with letters, numbers or underscores and a password up to 1024 bytes.",
      );
    const registering = req.path === "/register";
    if (registering && [...password].length < 15)
      fail(400, "Use a password of at least 15 characters.");
    limit("ip:" + req.ip, 30);
    limit("name:" + name.toLowerCase(), 15);
    if (hashing >= 2) fail(429, "Sign-in is busy. Try again shortly.");
    let user = sql("SELECT id,salt,hash FROM users WHERE name=?").get(
      name.toLowerCase(),
    );
    const salt =
      registering || !user ? randomBytes(16) : Buffer.from(user.salt);
    hashing++;
    let hash;
    try {
      hash = await passwordHash(password, salt);
    } finally {
      hashing--;
    }
    if (registering) {
      user = sql(
        "INSERT INTO users(name,salt,hash) VALUES(?,?,?) ON CONFLICT(name) DO NOTHING RETURNING id",
      ).get(name.toLowerCase(), salt, hash);
      if (!user) fail(409, "That username is unavailable.");
    } else if (!user || !timingSafeEqual(hash, user.hash))
      fail(401, "Username or password is incorrect.");
    res.json({
      session: issue("account", user.id, req.accountOrigin, null, day),
    });
  });
  auth.use((req, _res, next) => {
    req.login = read(
      req.headers.authorization?.replace(/^Bearer /, ""),
      "account",
      req.accountOrigin,
    );
    if (!req.login) fail(401, "Please sign in.");
    next();
  });
  auth.post("/status", async (req, res) =>
    res.json(await member(req.login.uid)),
  );
  auth.post("/logout", (req, res) => {
    sql("DELETE FROM tickets WHERE uid=?").run(req.login.uid);
    res.json({});
  });
  auth.post("/grant", (req, res) => {
    const { mirror, challenge } = req.body;
    if (
      !mirrors.has(mirror) ||
      !validToken(challenge) ||
      (req.accountOrigin !== primary && req.accountOrigin !== fallback(mirror))
    )
      fail(400, "Invalid mirror request.");
    const code = issue(
      "grant",
      req.login.uid,
      mirror,
      challenge,
      60_000,
      req.login.key,
    );
    res.json({ url: mirror + api + "/finish?code=" + code });
  });
  auth.post("/discord/start", (req, res) => {
    if (!discord) fail(503, "Discord linking is not configured.");
    const state = issue(
      "oauth",
      req.login.uid,
      req.accountOrigin,
      req.login.key,
      600_000,
      req.login.key,
    );
    const params = new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      redirect_uri: req.accountOrigin + "/discord/callback",
      response_type: "code",
      scope: "identify",
      state,
      prompt: "consent",
    });
    res.json({ url: "https://discord.com/oauth2/authorize?" + params });
  });
  auth.post("/discord/finish", async (req, res) => {
    const { state, code } = req.body;
    if (
      !discord ||
      !validToken(state) ||
      typeof code !== "string" ||
      !sql(
        "DELETE FROM tickets WHERE key=? AND kind='oauth' AND site=? AND binding=? AND expires>?",
      ).run(digest(state), req.accountOrigin, req.login.key, now()).changes
    )
      fail(400, "Discord link expired. Start again.");
    const opts = { signal: AbortSignal.timeout(7000) };
    const exchange = await discordFetch(
      "https://discord.com/api/v10/oauth2/token",
      {
        ...opts,
        method: "POST",
        body: new URLSearchParams({
          client_id: env.DISCORD_CLIENT_ID,
          client_secret: env.DISCORD_CLIENT_SECRET,
          grant_type: "authorization_code",
          redirect_uri: req.accountOrigin + "/discord/callback",
          code,
        }),
      },
    );
    if (!exchange.ok)
      fail(400, "Discord authorization failed. Try linking again.");
    const { access_token } = await exchange.json();
    const identity = await discordFetch(
      "https://discord.com/api/v10/users/@me",
      { ...opts, headers: { Authorization: "Bearer " + access_token } },
    );
    if (!identity.ok) fail(502, "Discord could not verify your identity.");
    const { id } = await identity.json();
    if (!/^\d{15,20}$/.test(id)) fail(502, "Invalid Discord identity.");
    if (!read(req.headers.authorization.slice(7), "account", req.accountOrigin))
      fail(401, "Please sign in again.");
    const result = sql(
      "UPDATE OR IGNORE users SET discord=?,premium=0,boost=0,checked=0 WHERE id=?",
    ).run(id, req.login.uid);
    if (!result.changes) fail(409, "That Discord account is already linked.");
    res.json(await member(req.login.uid));
  });
  auth.post("/discord/unlink", (req, res) => {
    sql(
      "UPDATE users SET discord=NULL,premium=0,boost=0,checked=0 WHERE id=?",
    ).run(req.login.uid);
    res.json({});
  });
  auth.use((_req, res) => res.sendStatus(404));
  const shell = express.Router();
  shell.use(cookieParser(), (_req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  shell.get("/start", (req, res) => {
    const nonce = token();
    res.cookie(challengeCookie, nonce, { ...cookie, maxAge: 600_000 });
    const qs = new URLSearchParams({
      mirror: req.accountOrigin,
      challenge: digest(nonce),
    });
    if (req.query.local === "1")
      return res.redirect(303, fallback(req.accountOrigin) + "/?" + qs);
    const href = (site) => site + "/?" + qs.toString().replaceAll("&", "&amp;");
    res
      .set(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; connect-src " +
          primary +
          "; frame-ancestors 'none'; base-uri 'none'",
      )
      .type("html")
      .send(
        '<meta name="viewport" content="width=device-width"><title>Shadow sign-in</title><p>Opening Shadow accounts…</p><p><a id="primary" href="' +
          href(primary) +
          '">Open account domain</a></p><p><a id="mirror" href="' +
          href(fallback(req.accountOrigin)) +
          '">Sign in on this mirror</a></p><script src="' +
          api +
          '/choose.js"></script>',
      );
  });
  shell.get("/choose.js", (_req, res) => res.sendFile(asset("choose.js")));
  shell.get("/finish", (req, res) => {
    const nonce = req.cookies[challengeCookie];
    const session = token();
    // Rotate the grant into a mirror session in one write, even across cluster workers.
    if (
      !validToken(nonce) ||
      !validToken(req.query.code) ||
      !sql(`UPDATE tickets SET key=?, kind='mirror', binding=NULL, expires=?
        WHERE key=? AND kind='grant' AND site=? AND binding=? AND expires>?`).run(
        digest(session),
        now() + 30 * day,
        digest(req.query.code),
        req.accountOrigin,
        digest(nonce),
        now(),
      ).changes
    )
      fail(400, "Sign-in expired. Open Accounts on this mirror again.");
    res.clearCookie(challengeCookie, cookie);
    res.cookie(shellCookie, session, { ...cookie, maxAge: 30 * day });
    res.redirect(303, "/");
  });
  shell.get("/ads", async (req, res) => {
    const login = read(req.cookies[shellCookie], "mirror", req.accountOrigin);
    const status = login && (await member(login.uid));
    res.json({ showAds: !(status?.premium || status?.booster) });
  });
  shell.use((_req, res) => res.sendStatus(404));
  function errors(err, _req, res, _next) {
    res.status(err.publicStatus || (err.status === 413 ? 413 : 500)).json({
      error: err.publicStatus ? err.message : "Account service unavailable.",
    });
  }
  auth.use(errors);
  shell.use(errors);
  const isLoginHost = (host) => loginOrigins.has("https://" + host);
  return {
    isLoginHost,
    close() {
      clearInterval(timer);
      db.close();
    },
    middleware(req, res, next) {
      req.accountOrigin = "https://" + req.headers.host;
      if (isLoginHost(req.headers.host)) return auth(req, res, next);
      if (mirrors.has(req.accountOrigin) && req.path.startsWith(api + "/")) {
        req.url = req.url.slice(api.length);
        return shell(req, res, next);
      }
      next();
    },
  };
}
