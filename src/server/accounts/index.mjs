import express from "express";
import { blockedSignupName } from "./username.mjs";
import { accountDomains } from "./domains.mjs";
import { cdnHostRouter, cdnHostStore } from "./cdn-hosts.mjs";
import { posix } from "node:path";
import { features, permissionStore, premiumRolesOf } from "./permissions.mjs";
import { premiumOffer } from "./premium.mjs";
import { createDesktops } from "../desk.mjs";
import { musicLibrary } from "./music.mjs";
import { addonPitches, createAddon } from "../member-addon.mjs";
import cookieParser from "cookie-parser";
import { createHash, randomBytes, timingSafeEqual, argon2 } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { mkdirSync, chmodSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Bump when the Dusq survey changes: partial answers to older versions are asked again. */
export const DUSQ_SURVEY = 2;

const derive = promisify(argon2);
const token = () => randomBytes(32).toString("base64url");
const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const day = 86400_000;
// Both sign-ins (the login site's account session and a mirror's session) last this long and slide:
// used at least a day after they were last renewed, they're pushed out to the full length again.
const SESSION_TTL = 30 * day;
const api = "/v1/api/account";
const cookie = { httpOnly: true, secure: true, sameSite: "lax", path: "/" };
const accountCookie = "__Host-shadow-account";
const accountCookieOptions = { ...cookie, sameSite: "none" };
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

export function accounts(
  env = process.env,
  discordFetch = fetch,
  lookupDomain = fetch,
  signupFactory,
  { addonPath = () => "/g4n8q2x/h7m3k9r/", builtPage = () => null } = {},
) {
  const primary = origin(env.SHADOW_ACCOUNT_ORIGIN);
  let cdnHosts;
  const { approved, fallback, mirrorForLogin, isCdn } = accountDomains(
    env,
    primary,
    lookupDomain,
    (hostname) => cdnHosts?.has(hostname),
  );
  const framed = (res, site) =>
    res.set(
      "Content-Security-Policy",
      res
        .get("Content-Security-Policy")
        .replace("frame-ancestors 'none'", "frame-ancestors " + site),
    );
  const roles = new Set(
    (env.DISCORD_PREMIUM_ROLE_IDS || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );
  const guild = env.DISCORD_GUILD_ID || "1187434330033758329";
  const admins = new Set(
    (env.SHADOW_ADMIN_DISCORD_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const discord = Boolean(
    env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_BOT_TOKEN,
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
  // Each account's sync code (public/assets/js/sync.js): signed-in members sync through it.
  if (!sql("PRAGMA table_info(users)").all().some((c) => c.name === "sync"))
    db.exec("ALTER TABLE users ADD COLUMN sync TEXT");
  // For the admin dashboard's Members numbers: when an account was made (unknown before this column)
  // and when it last had Shadow open (the shell's presence ping, at most every 5 minutes).
  for (const col of ["created", "seen"])
    if (!sql("PRAGMA table_info(users)").all().some((c) => c.name === col))
      db.exec(`ALTER TABLE users ADD COLUMN ${col} INTEGER`);
  // What members play and favourite (the games library and the embed page report these).
  db.exec(`CREATE TABLE IF NOT EXISTS game_plays(uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, game TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '', plays INTEGER NOT NULL DEFAULT 0, seconds INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(uid, game));
    CREATE TABLE IF NOT EXISTS game_favorites(uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, game TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '', added INTEGER NOT NULL, PRIMARY KEY(uid, game));`);
  db.exec(`CREATE TABLE IF NOT EXISTS dusq_answers (
    uid INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    complete INTEGER NOT NULL, record TEXT NOT NULL)`);
  cdnHosts = cdnHostStore(db);
  const rules = permissionStore(db, roles);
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
  // Slides a session that is in use back out to SESSION_TTL (at most once a day per session), and
  // re-sets its cookie when one is given.
  function renew(raw, login, res, cookieName, options) {
    if (!login || login.expires - now() > SESSION_TTL - day) return;
    const expires = now() + SESSION_TTL;
    sql("UPDATE tickets SET expires=? WHERE key=? AND kind=?").run(expires, digest(raw), login.kind);
    login.expires = expires;
    if (cookieName) res.cookie(cookieName, raw, { ...options, maxAge: SESSION_TTL });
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
      "SELECT discord,premium,boost,checked,roles FROM users WHERE id=?",
    ).get(uid);
    if (discord && user.discord && now() - user.checked >= 300_000) {
      // Reserve this refresh across workers. Expired privileges are denied while checking.
      const lease = now() - 270_000;
      const claimed = sql(
        "UPDATE users SET checked=?,roles='[]',premium=0,boost=0 WHERE id=? AND discord=? AND checked=?",
      ).run(lease, uid, user.discord, user.checked);
      if (claimed.changes) {
        const r = await discordFetch(
          "https://discord.com/api/v10/guilds/" +
            guild +
            "/members/" +
            user.discord,
          {
            headers: { Authorization: "Bot " + env.DISCORD_BOT_TOKEN },
            signal: AbortSignal.timeout(5000),
          },
        ).catch(() => null);
        if (r?.ok || r?.status === 404) {
          const m = r.ok ? await r.json() : {};
          const roleIds = m.roles || [];
          sql(
            "UPDATE users SET premium=?,boost=?,roles=?,checked=? WHERE id=? AND discord=? AND checked=?",
          ).run(
            Number(roleIds.some((id) => roles.has(id))),
            Number(Boolean(m.premium_since)),
            JSON.stringify(roleIds),
            now(),
            uid,
            user.discord,
            lease,
          );
        }
      }
      user = sql(
        "SELECT discord,premium,boost,checked,roles FROM users WHERE id=?",
      ).get(uid);
    }
    const groups = new Set([
      "public",
      ...(discord && user.discord ? JSON.parse(user.roles) : []),
    ]);
    if (discord && user.boost) groups.add("boost");
    return {
      permissions: rules.evaluate(groups),
      admin: discord && admins.has(user.discord),
      premiumRole: premiumRolesOf(roles).some((id) => groups.has(id)),
      linked: !!user.discord,
      premium: discord && !!user.premium,
      booster: discord && !!user.boost,
      discordEnabled: discord,
    };
  }
  const favoritesOf = (uid) =>
    sql("SELECT game, label FROM game_favorites WHERE uid=? ORDER BY added DESC").all(uid).map((r) => ({ ...r }));
  /** Most-played games (by time, then opens) and favourites, for the account page and the shell. */
  function gameStats(uid) {
    const games = sql(
      "SELECT game, label, plays, seconds, last FROM game_plays WHERE uid=? ORDER BY seconds DESC, plays DESC LIMIT 5",
    )
      .all(uid)
      .map((r) => ({ ...r }));
    const totals = sql("SELECT COUNT(*) games, COALESCE(SUM(plays),0) plays, COALESCE(SUM(seconds),0) seconds FROM game_plays WHERE uid=?").get(uid);
    return {
      topGame: games[0] || null,
      topGames: games,
      gameTotals: { ...totals },
      favorites: favoritesOf(uid),
    };
  }
  // A member's own PCs (../desk.mjs); null unless ShadowDesk is installed and SHADOW_DESK_ORIGIN is set.
  const desktops = createDesktops?.({ express, db, env, primary, limit, fail, member });
  // A private extra for some members (../member-addon.mjs); null unless it's installed and configured.
  const addon = createAddon?.({ express, db, env, primary, limit, fail, member, session: memberSession,
    account: (req) => (req.accountOrigin === primary ? read(req.cookies?.[accountCookie], "account", primary) : undefined),
    approved, isCdn, pathFor: addonPath,
    // What a Premium page answers someone without it: sends the tab to shadow://premium, with `perk` first.
    locked: (perk, host) => String(builtPage("/premium.html", host) ?? readFileSync(asset("../../../public/premium.html"))).replace(/<body\b/, `<body data-perk="${perk}"`) });
  const premiumRoles = premiumRolesOf(roles);
  const offer = premiumOffer({ env, desktops: !!desktops, extra: addon ? addonPitches : [], evaluate: rules.evaluate, premiumRoles });
  const auth = express.Router();
  auth.use(cookieParser());
  auth.use((_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    next();
  });
  let signup;
  try {
    signup = signupFactory?.({ db, env, limit, fail });
    signup?.assets(auth);
  } catch (err) {
    console.error("[accounts] Signup middleware unavailable:", err.message);
    const unavailable = () => fail(503, "Registration is temporarily unavailable.");
    signup = { challenge: unavailable, verify: unavailable };
  }
  // Optional private middleware can serve the profile collector before this fallback.
  auth.get("/signup-profile.js", (_req, res) => res.type("js").send("export function collectProfile() {}"));
  auth.get("/available", async (req, res) => {
    const caller = req.headers.origin;
    res.vary("Origin");
    res.vary("Referer");
    if (caller && caller !== req.accountOrigin) {
      let ref;
      try {
        if (req.headers.referer) ref = new URL(req.headers.referer).origin;
      } catch {
        return res.sendStatus(403);
      }
      if ((ref && ref !== caller) || !(await approved(caller)))
        return res.sendStatus(403);
      res.set("Access-Control-Allow-Origin", caller);
    }
    res.send("shadow-accounts");
  });
  auth.get(["/", "/discord/callback", ...(desktops ? ["/desktops"] : [])], async (req, res) => {
    const site = req.query.mirror;
    if (site !== undefined) {
      if (
        !(await approved(site)) ||
        (req.accountOrigin !== primary && req.accountOrigin !== fallback(site))
      )
        return res.sendStatus(403);
      framed(res, site);
    }
    if (req.path === "/desktops") return desktops.page(res);
    if (signup?.pagePolicy) res.set("Content-Security-Policy", signup.pagePolicy(res.get("Content-Security-Policy"), req.accountOrigin));
    res.sendFile(asset("account.html"));
  });
  auth.get("/brand.png", (_req, res) =>
    res.sendFile(asset("../../../public/assets/imgs/icons/logo.png")),
  );
  auth.get("/font.ttf", (_req, res) =>
    res.sendFile(asset("../fonts/DMSans-500.ttf")),
  );
  // Shadow's own design tokens and font, so this page looks like the rest of Shadow (the CSP keeps
  // everything on this origin).
  auth.get("/themes.css", (_req, res) =>
    res.sendFile(asset("../../../public/css/themes.css")),
  );
  for (const weight of [400, 500, 600])
    auth.get(`/poppins-${weight}.ttf`, (_req, res) =>
      res.sendFile(asset(`../fonts/Poppins-${weight}.ttf`)),
    );
  for (const file of ["account.js", "account.css"])
    auth.get("/" + file, (_req, res) => res.sendFile(asset(file)));
  desktops?.open(auth);
  addon?.open(auth);
  auth.use(
    (req, res, next) =>
      req.method === "POST" &&
      req.headers.origin === req.accountOrigin &&
      req.is("application/json")
        ? next()
        : res.sendStatus(403),
  );
  auth.post("/register", express.json({ limit: "12kb" })); // may include a managed CAPTCHA token
  auth.use(express.json({ limit: "4kb" }));
  auth.post("/signup-challenge", (req, res) => signup ? signup.challenge(req, res) : res.json({ enabled: false }));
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
    if (registering && [...password].length < 8)
      fail(400, "Use a password of at least 8 characters.");
    limit("ip:" + req.ip, 30);
    limit("name:" + name.toLowerCase(), 15);
    // Reject unavailable names before spending the one-use signup proof.
    if (
      registering &&
      (blockedSignupName(name) || sql("SELECT 1 FROM users WHERE name=?").get(name.toLowerCase()))
    )
      fail(409, "That username is unavailable.");
    if (registering && signup) await signup.verify(req);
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
        "INSERT INTO users(name,salt,hash,created,seen) VALUES(?,?,?,?,?) ON CONFLICT(name) DO NOTHING RETURNING id",
      ).get(name.toLowerCase(), salt, hash, Date.now(), Date.now());
      if (!user) fail(409, "That username is unavailable.");
    } else if (!user || !timingSafeEqual(hash, user.hash))
      fail(401, "Username or password is incorrect.");
    const session = issue("account", user.id, req.accountOrigin, null, SESSION_TTL);
    if (req.accountOrigin === primary)
      res.cookie(accountCookie, session, { ...accountCookieOptions, maxAge: SESSION_TTL });
    res.json({ session });
  });
  auth.use((req, res, next) => {
    const central = req.accountOrigin === primary;
    const bearer = req.headers.authorization?.replace(/^Bearer /, "");
    const saved = central && req.cookies[accountCookie];
    req.login = read(bearer, "account", req.accountOrigin);
    if (req.login && central && !saved && req.path === "/status")
      res.cookie(accountCookie, bearer, {
        ...accountCookieOptions,
        maxAge: req.login.expires - now(),
      });
    let raw = bearer;
    if (!req.login && saved) {
      req.login = read(saved, "account", req.accountOrigin);
      raw = saved;
    }
    if (!req.login) fail(401, "Please sign in.");
    renew(raw, req.login, res, central ? accountCookie : null, accountCookieOptions);
    next();
  });
  auth.post("/status", async (req, res) => {
    const status = await member(req.login.uid);
    const { url, owned, perks } = offer(status.permissions, status.premiumRole);
    res.json({
      ...status,
      missing: perks.filter((p) => !p.have && p.key !== "desktop").map((p) => p.short),
      upgrade: owned ? null : url,
      name: sql("SELECT name FROM users WHERE id=?").get(req.login.uid)?.name,
      ...gameStats(req.login.uid),
    });
  });
  desktops?.routes(auth);
  async function guildRoles() {
    const r = await discordFetch(
      "https://discord.com/api/v10/guilds/" + guild + "/roles",
      {
        headers: { Authorization: "Bot " + env.DISCORD_BOT_TOKEN },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!r.ok) {
      // Admin-only route: surface Discord's status/code so a bad token (401) vs. bot not in the
      // guild / wrong guild ID (403 50001, 404 10004) vs. rate limit (429) is obvious.
      const body = await r.json().catch(() => ({}));
      console.error(
        `[accounts] GET guild ${guild} roles -> ${r.status}`,
        body.code ?? "",
        body.message ?? "",
      );
      fail(
        502,
        `Unable to load Shadow server roles (Discord ${r.status}${body.code ? " / " + body.code : ""}). Check the bot installation and try again.`,
      );
    }
    return (await r.json())
      .filter((role) => role.id !== guild)
      .sort((a, b) => b.position - a.position)
      .map(({ id, name, color, colors }) => {
        // Discord's newer `colors.primary_color` wins over the legacy `color`; 0 means "no colour".
        const c = colors?.primary_color || color;
        return {
          id,
          name,
          color: c ? "#" + c.toString(16).padStart(6, "0") : null,
        };
      });
  }
  // One perk rule (feature -> groups), guarded by its revision. Shared by the account page and
  // the mirror's admin dashboard.
  async function saveRule({ feature, groups, revision } = {}, stillAdmin = () => true) {
    if (
      !Object.hasOwn(features, feature) ||
      !Array.isArray(groups) ||
      groups.length > 260 ||
      !Number.isSafeInteger(revision)
    )
      fail(400, "Invalid permission rule.");
    const valid = new Set([
      "public",
      "boost",
      ...(await guildRoles()).map((r) => r.id),
    ]);
    if (!groups.every((g) => valid.has(g)))
      fail(400, "A selected role no longer exists. Reload the roles.");
    if (!stillAdmin()) fail(403, "Sign in as an administrator again.");
    if (!rules.update(feature, [...new Set(groups)], revision))
      fail(
        409,
        "Another administrator changed this permission. Reload roles and try again.",
      );
    return rules.current();
  }
  const perkModel = async () => ({
    guild,
    roles: await guildRoles(),
    features,
    rules: rules.current(),
  });
  auth.post("/logout", (req, res) => {
    sql("DELETE FROM tickets WHERE uid=?").run(req.login.uid);
    if (req.accountOrigin === primary) res.clearCookie(accountCookie, accountCookieOptions);
    res.json({});
  });
  auth.post("/grant", async (req, res) => {
    const { mirror, challenge } = req.body;
    if (
      !(await approved(mirror)) ||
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
      req.body.tab ? req.login.key + ":tab" : req.login.key,
      600_000,
      req.login.key,
    );
    const params = new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      redirect_uri:
        (req.body.tab ? primary : req.accountOrigin) + "/discord/callback",
      response_type: "code",
      scope: "identify",
      state,
      prompt: "consent",
    });
    res.json({ url: "https://discord.com/oauth2/authorize?" + params });
  });
  auth.post("/discord/finish", async (req, res) => {
    const { state, code } = req.body;
    const ticket =
      discord &&
      validToken(state) &&
      typeof code === "string" &&
      sql(
        "DELETE FROM tickets WHERE key=? AND kind='oauth' AND site=? AND binding IN (?,?) AND expires>? RETURNING binding",
      ).get(
        digest(state),
        req.accountOrigin,
        req.login.key,
        req.login.key + ":tab",
        now(),
      );
    if (!ticket) fail(400, "Discord link expired. Start again.");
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
          redirect_uri:
            (ticket.binding.endsWith(":tab") ? primary : req.accountOrigin) +
            "/discord/callback",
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
      "UPDATE OR IGNORE users SET discord=?,roles='[]',premium=0,boost=0,checked=0 WHERE id=?",
    ).run(id, req.login.uid);
    if (!result.changes) fail(409, "That Discord account is already linked.");
    res.json(await member(req.login.uid));
  });
  auth.post("/discord/unlink", (req, res) => {
    sql(
      "UPDATE users SET discord=NULL,roles='[]',premium=0,boost=0,checked=0 WHERE id=?",
    ).run(req.login.uid);
    res.json({});
  });
  auth.use((_req, res) => res.sendStatus(404));
  const shell = express.Router();
  shell.use(cookieParser(), (req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    });
    const raw = req.cookies[shellCookie];
    renew(raw, read(raw, "mirror", req.accountOrigin), res, shellCookie, cookie);
    next();
  });
  shell.get("/enabled", (req, res) =>
    res.json({ enabled: true, primary, fallback: fallback(req.accountOrigin), ...(desktops && { desktops: true }), member: !!read(req.cookies[shellCookie], "mirror", req.accountOrigin),
      // Premium pages everyone can find: until they have the perk, these open what it is and how to get it.
      ...(addon && { pages: addon.pages }) }),
  );
  shell.get("/entry.js", (_req, res) =>
    res.sendFile(asset("../../../public/assets/js/account-entry.js")),
  );
  shell.get("/probe.js", (_req, res) => res.sendFile(asset("probe.js")));
  // A CDN pull zone sends its origin's hostname (an approved mirror) as Host, so the browser is on
  // a saved CDN hostname while the server sees another one. choose.js names the page's origin in
  // X-Shadow-Mirror; it counts only when it's a saved CDN host. The mirror session itself is kept
  // under the Host the server sees, so every later request on that pull zone finds it.
  const cdnMirror = (req) => {
    const claimed = req.get("x-shadow-mirror");
    return claimed && claimed !== req.accountOrigin && isCdn(claimed) ? claimed : undefined;
  };
  shell.post("/challenge", (req, res) => {
    const origin = req.headers.origin;
    if (origin !== req.accountOrigin && !(origin && origin === cdnMirror(req))) return res.sendStatus(403);
    const nonce = token();
    res.cookie(challengeCookie, nonce, { ...cookie, maxAge: 600000 });
    res.json({ challenge: digest(nonce) });
  });
  shell.get("/start", (req, res) => {
    const backup = isCdn(req.accountOrigin) ? "" : fallback(req.accountOrigin);
    // The login site's pages a Shadow tab can show: the account, or the member's own PCs.
    const page = desktops && req.query.page === "desktops" ? "desktops" : "";
    const title = page ? "Desktops" : "My Account";
    res
      .set(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; frame-src " +
          primary +
          (backup && " " + backup) +
          "; connect-src 'self' " +
          primary +
          (backup && " " + backup) +
          "; frame-ancestors 'self'; base-uri 'none'",
      )
      .type("html")
      .send(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="${api}/wrap.css"></head><body data-primary="${primary}" data-fallback="${backup}" data-page="${page}"><p role="status">Connecting to Shadow accounts…</p><script type="module" src="${api}/choose.js"></script></body></html>`,
      );
  });
  shell.get("/wrap.css", (_req, res) =>
    res
      .type("css")
      .send(
        "html,body,iframe{width:100%;height:100%;margin:0;border:0}body{background:#10101b;color:#dbd8ec;font:16px system-ui}p{position:absolute;inset:40% 1rem auto;text-align:center}iframe{position:absolute;inset:0;background:#10101b}",
      ),
  );
  shell.get("/choose.js", (_req, res) => res.sendFile(asset("choose.js")));
  shell.get("/finish", (req, res) => {
    const nonce = req.cookies[challengeCookie];
    const session = token();
    // Rotate the grant into a mirror session in one write, even across cluster workers.
    if (
      !validToken(nonce) ||
      !validToken(req.query.code) ||
      !sql(`UPDATE tickets SET key=?, kind='mirror', site=?, binding=NULL, expires=?
        WHERE key=? AND kind='grant' AND site IN (?, ?) AND binding=? AND expires>?`).run(
        digest(session),
        req.accountOrigin,
        now() + SESSION_TTL,
        digest(req.query.code),
        req.accountOrigin,
        cdnMirror(req) ?? req.accountOrigin,
        digest(nonce),
        now(),
      ).changes
    )
      fail(400, "Sign-in expired. Open Accounts on this mirror again.");
    res.clearCookie(challengeCookie, cookie);
    res.cookie(shellCookie, session, { ...cookie, maxAge: SESSION_TTL });
    if (req.query.tab === "1") return res.sendStatus(204);
    res.redirect(303, "/");
  });
  const guest = () => rules.evaluate(new Set(["public"]));
  async function allowed(req, feature) {
    if (guest()[feature]) return true;
    if (!req) return false;
    if (!(await approved("https://" + req.headers.host))) return false;
    const session = memberSession(req);
    return !!session && (await member(session.uid)).permissions[feature];
  }
  function memberSession(req) {
    const raw = (req.headers.cookie || "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(shellCookie + "="))
      ?.slice(shellCookie.length + 1);
    return read(raw, "mirror", "https://" + req.headers.host);
  }
  // The signed-in member's sync code, made on first use. Shadow keeps it with the account, so
  // account sync is encrypted at rest but not end-to-end (a code typed by hand still is).
  const SYNC_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
  shell.get("/sync-code", (req, res) => {
    const site = req.get("sec-fetch-site");
    if (site && site !== "same-origin") return res.sendStatus(403);
    const login = read(req.cookies[shellCookie], "mirror", req.accountOrigin);
    if (!login) return res.status(401).json({ error: "Not signed in." });
    let code = sql("SELECT sync FROM users WHERE id=?").get(login.uid)?.sync;
    if (!code) {
      const fresh = [...randomBytes(24)]
        .map((b) => SYNC_ALPHABET[b % SYNC_ALPHABET.length])
        .join("");
      sql("UPDATE users SET sync=? WHERE id=? AND sync IS NULL").run(fresh, login.uid);
      code = sql("SELECT sync FROM users WHERE id=?").get(login.uid).sync;
    }
    res.json({ code, account: login.uid });
  });
  shell.get("/access/roblox", async (req, res) =>
    res.sendStatus((await allowed(req, "roblox")) ? 204 : 403),
  );
  shell.get("/ads", async (req, res) => {
    const login = read(req.cookies[shellCookie], "mirror", req.accountOrigin);
    const status = login && (await member(login.uid));
    // `member` tells the shell it's worth re-checking (roles can change while Shadow is open).
    res.json({
      showAds: !(status?.permissions || guest()).noAds,
      member: !!status,
    });
  });
  // The signed-in member on this mirror, for the shell's own account surfaces (home page card,
  // settings, prompts). Same-origin only; signed-out answers {signedIn:false}.
  const sameOrigin = (req) => {
    const site = req.get("sec-fetch-site");
    return !site || site === "same-origin";
  };
  const shellLogin = (req) => read(req.cookies[shellCookie], "mirror", req.accountOrigin);
  addon?.routes(shell, { sameOrigin });
  // What this member's account adds to the shell (tabs.js loadExtras): {} for almost everyone.
  shell.get("/extras", async (req, res) => {
    if (!sameOrigin(req)) return res.sendStatus(403);
    const login = shellLogin(req);
    res.json((login && (await addon?.extras(login.uid, req))) || {});
  });
  // What Premium has, and which of it this visitor has already.
  shell.get("/premium", async (req, res) => {
    if (!sameOrigin(req)) return res.sendStatus(403);
    const login = shellLogin(req);
    const status = login && (await member(login.uid));
    res.json({ signedIn: !!login, linked: !!status?.linked, ...offer(status?.permissions ?? null, status?.premiumRole) });
  });
  shell.get("/me", async (req, res) => {
    if (!sameOrigin(req)) return res.sendStatus(403);
    const login = shellLogin(req);
    if (!login) return res.json({ signedIn: false });
    const status = await member(login.uid);
    res.json({
      signedIn: true,
      name: sql("SELECT name FROM users WHERE id=?").get(login.uid)?.name,
      linked: status.linked,
      premium: status.premium,
      ...gameStats(login.uid),
    });
  });
  const gameJson = express.json({ limit: "64kb" });
  const gameKey = (v) => (typeof v === "string" && /^[\w./%~+-]{1,200}$/.test(v) && !v.includes("..") ? v : null);
  const gameLabel = (v) => (typeof v === "string" ? v.slice(0, 80) : "");
  const signedIn = (req, res, next) => {
    if (!sameOrigin(req) || !req.is("application/json")) return res.sendStatus(403);
    req.member = shellLogin(req);
    if (!req.member) return res.status(401).json({ error: "Not signed in." });
    next();
  };
  // A game opened (seconds 0 counts a play) or still being played (seconds since the last report).
  shell.post("/games/played", gameJson, signedIn, (req, res) => {
    const game = gameKey(req.body?.game);
    const seconds = Math.min(Math.max(0, Math.floor(Number(req.body?.seconds) || 0)), 120);
    if (!game) return res.status(400).json({ error: "Invalid game." });
    limit("play:" + req.member.uid, 600);
    sql(`INSERT INTO game_plays(uid, game, label, plays, seconds, last) VALUES(?,?,?,?,?,?)
      ON CONFLICT(uid, game) DO UPDATE SET plays=plays+excluded.plays, seconds=seconds+excluded.seconds, last=excluded.last,
      label=CASE WHEN excluded.label<>'' THEN excluded.label ELSE label END`).run(
      req.member.uid, game, gameLabel(req.body.label), seconds ? 0 : 1, seconds, now(),
    );
    res.sendStatus(204);
  });
  shell.get("/games/favorites", (req, res) => {
    if (!sameOrigin(req)) return res.sendStatus(403);
    const login = shellLogin(req);
    if (!login) return res.status(401).json({ error: "Not signed in." });
    res.json({ favorites: favoritesOf(login.uid) });
  });
  // {game, label, on}: add or remove one. {merge: [{game, label}]}: add these (a device's local list).
  shell.post("/games/favorites", gameJson, signedIn, (req, res) => {
    const add = sql("INSERT OR IGNORE INTO game_favorites(uid, game, label, added) VALUES(?,?,?,?)");
    const items = Array.isArray(req.body?.merge) ? req.body.merge.slice(0, 500) : [req.body];
    for (const item of items) {
      const game = gameKey(item?.game);
      if (!game) continue;
      if (Array.isArray(req.body?.merge) || item.on !== false) add.run(req.member.uid, game, gameLabel(item.label), now());
      else sql("DELETE FROM game_favorites WHERE uid=? AND game=?").run(req.member.uid, game);
    }
    if (sql("SELECT COUNT(*) n FROM game_favorites WHERE uid=?").get(req.member.uid).n > 1000)
      sql("DELETE FROM game_favorites WHERE uid=? AND game NOT IN (SELECT game FROM game_favorites WHERE uid=? ORDER BY added DESC LIMIT 1000)").run(req.member.uid, req.member.uid);
    res.json({ favorites: favoritesOf(req.member.uid) });
  });
  const music = musicLibrary({ express, db, limit, fail });
  shell.use("/music", (req, res, next) => {
    if (!sameOrigin(req) || (req.method !== "GET" && !req.is("application/json"))) return res.sendStatus(403);
    req.uid = shellLogin(req)?.uid;
    if (!req.uid) return res.status(401).json({ error: "Not signed in." });
    next();
  }, music);
  // Role perks for the mirror's admin dashboard (admin.html): the same rules the account page
  // edited, read and saved with this mirror's member cookie. Same-origin JSON only.
  const isAdminUid = (uid) =>
    !!discord && admins.has(sql("SELECT discord FROM users WHERE id=?").get(uid)?.discord);
  const shellAdmin = (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (!sameOrigin(req)) return res.sendStatus(403);
    req.member = shellLogin(req);
    if (!req.member) return res.status(401).json({ error: "Not signed in." });
    if (!isAdminUid(req.member.uid))
      return res.status(403).json({ error: "Administrator access required." });
    next();
  };
  shell.get("/admin/perks", shellAdmin, async (_req, res) => res.json(await perkModel()));
  shell.post("/admin/perks", gameJson, shellAdmin, async (req, res) => {
    if (!req.is("application/json")) return res.sendStatus(415);
    res.json(await saveRule(req.body, () => isAdminUid(req.member.uid)));
  });
  shell.use((_req, res) => res.sendStatus(404));
  function errors(err, _req, res, _next) {
    res.status(err.publicStatus || (err.status === 413 ? 413 : 500)).json({
      error: err.publicStatus ? err.message : "Account service unavailable.",
    });
  }
  auth.use(errors);
  shell.use(errors);
  const isLoginHost = (host) =>
    "https://" + host === primary || !!mirrorForLogin("https://" + host);
  return {
    isLoginHost,
    addon: addon ?? null,
    /** Whether "https://host" is one of Shadow's approved mirrors (or a CDN mirror of one). */
    approvedOrigin: (origin) => approved(origin),
    /** POST/DELETE/GET CDN mirror hostnames with SHADOW_CDN_KEY; mount at /v1/api/cdn-hosts. */
    cdnHosts: cdnHostRouter(cdnHosts, env.SHADOW_CDN_KEY),
    allowed,
    /** The signed-in member's id on this site, if any. */
    userId: (req) => memberSession(req)?.uid,
    /** Notes that a member has Shadow open (presence pings); writes at most every 5 minutes. */
    touch(uid) {
      const t = Date.now();
      sql("UPDATE users SET seen=? WHERE id=? AND (seen IS NULL OR seen < ?)").run(t, uid, t - 300_000);
    },
    /** Account numbers for the admin dashboard. */
    stats({ days = 30 } = {}) {
      const t = Date.now();
      const count = (where = "1", ...args) => sql(`SELECT COUNT(*) n FROM users WHERE ${where}`).get(...args).n;
      const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
      const since = t - days * 86_400_000;
      const signups = new Map();
      for (const r of sql("SELECT created FROM users WHERE created >= ?").all(since)) {
        const d = dayOf(r.created);
        signups.set(d, (signups.get(d) ?? 0) + 1);
      }
      const games = sql(`SELECT game, MAX(label) label, COUNT(*) players, SUM(plays) plays, SUM(seconds) seconds
        FROM game_plays GROUP BY game ORDER BY players DESC, seconds DESC LIMIT 25`).all();
      const recentGames = sql(`SELECT game, MAX(label) label, COUNT(*) players, SUM(seconds) seconds
        FROM game_plays WHERE last >= ? GROUP BY game ORDER BY players DESC, seconds DESC LIMIT 25`).all(t - 7 * 86_400_000);
      return {
        total: count(),
        linked: count("discord IS NOT NULL"),
        premium: count("premium = 1"),
        boosters: count("boost = 1"),
        createdKnown: count("created IS NOT NULL"),
        new24h: count("created >= ?", t - 86_400_000),
        new7d: count("created >= ?", t - 7 * 86_400_000),
        active24h: count("seen >= ?", t - 86_400_000),
        active7d: count("seen >= ?", t - 7 * 86_400_000),
        active30d: count("seen >= ?", t - 30 * 86_400_000),
        signups: [...signups].map(([day, n]) => ({ day, n })).sort((a, b) => a.day.localeCompare(b.day)),
        games,
        recentGames,
        survey: sql("SELECT COUNT(*) n FROM dusq_answers WHERE complete = 1").get().n,
      };
    },
    /** Whether the signed-in member is a Shadow administrator (SHADOW_ADMIN_DISCORD_IDS). */
    async isAdmin(req) {
      const uid = memberSession(req)?.uid;
      if (!uid || !discord || !(await approved("https://" + req.headers.host))) return false;
      return admins.has(sql("SELECT discord FROM users WHERE id=?").get(uid)?.discord);
    },
    survey: {
      async status(req) {
        const uid = memberSession(req)?.uid;
        if (!uid || !(await approved("https://" + req.headers.host))) return null;
        const row = sql("SELECT complete, record FROM dusq_answers WHERE uid=?").get(uid);
        // asked: a finished answer, or a partial one to the current survey, so it doesn't come back
        // on other mirrors. A partial answer to an older version gets the current one.
        let version = 1;
        try { version = JSON.parse(row?.record ?? "{}").v ?? 1; } catch {}
        return { accountId: uid, complete: !!row?.complete, asked: !!row && (!!row.complete || version >= DUSQ_SURVEY) };
      },
      save(uid, answer) {
        limit("dusq:" + uid, 12);
        const accountName = sql("SELECT name FROM users WHERE id=?").get(uid).name;
        const games = sql("SELECT game, label, plays, seconds FROM game_plays WHERE uid=? ORDER BY seconds DESC, game").all(uid);
        const seconds = games.reduce((sum, game) => sum + game.seconds, 0);
        const record = { ...answer, v: DUSQ_SURVEY, accountId: uid, accountName, gamesPlayed: games.length,
          totalPlays: games.reduce((sum, game) => sum + game.plays, 0), hoursPlayed: seconds / 3600,
          playHistory: games.map((game) => ({ ...game, hours: game.seconds / 3600 })) };
        sql(`INSERT INTO dusq_answers(uid,complete,record) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE
          SET complete=excluded.complete,record=excluded.record WHERE dusq_answers.complete=0`)
          .run(uid, Number(!answer.partial), JSON.stringify(record));
      },
      rows: () => sql("SELECT record FROM dusq_answers").all().map((r) => JSON.parse(r.record)),
    },
    /** Whether the signed-in member is a Shadow administrator (SHADOW_ADMIN_DISCORD_IDS). */
    async isAdmin(req) {
      const uid = memberSession(req)?.uid;
      return !!uid && !!(await member(uid).catch(() => null))?.admin;
    },
    publicRoblox: () => guest().roblox,
    close() {
      clearInterval(timer);
      desktops?.close();
      addon?.close();
      db.close();
    },
    async middleware(req, res, next) {
      req.accountOrigin = "https://" + req.headers.host;
      if (isLoginHost(req.headers.host)) {
        if (
          req.accountOrigin !== primary &&
          !(await approved(mirrorForLogin(req.accountOrigin)))
        )
          return res.sendStatus(403);
        return auth(req, res, next);
      }
      if (req.path.startsWith(api + "/")) {
        if (!(await approved(req.accountOrigin))) {
          res.set("Cache-Control", "no-store");
          if (req.path === api + "/enabled")
            return res.json({ enabled: false });
          if (req.path === api + "/ads") return res.json({ showAds: true });
          if (req.path === api + "/access/roblox")
            return res.sendStatus(guest().roblox ? 204 : 403);
          return res.sendStatus(403);
        }
        req.url = req.url.slice(api.length);
        return shell(req, res, next);
      }
      let path;
      try {
        path = posix
          .normalize(decodeURIComponent(req.path))
          .toLowerCase()
          .replace(/\/+$/, "");
      } catch {
        return res.sendStatus(400);
      }
      let feature;
      if (["/ai.html", "/pages/ai.html", "/ask", "/csrf-token"].includes(path))
        feature = "ai";
      /* Resume the page role check when the Roblox player ships.
      if (
        ["/roblox.html", "/pages/roblox.html", "/v1/api/native-join"].includes(
          path,
        ) ||
        path === "/webclient" ||
        path.startsWith("/webclient/") ||
        (!path &&
          (req.query.player === "roblox" ||
            req.query.url === "shadow://roblox"))
      )
        feature = "roblox";
      */
      if (path === "/v1/api/native-join" || path === "/webclient" || path.startsWith("/webclient/"))
        feature = "roblox";
      if (path === "/in" || path.startsWith("/in/")) feature = "video";
      if (feature) {
        res.vary("Cookie");
        // Both static handlers normally set public caching. Access can change between requests.
        const original = res.setHeader.bind(res);
        res.setHeader = (k, v) =>
          original(
            k,
            String(k).toLowerCase() === "cache-control"
              ? "private, no-store"
              : v,
          );
        res.set("Cache-Control", "private, no-store");
        if (!(await allowed(req, feature))) {
          const message =
            features[feature] + " requires a Shadow role with access.";
          if (req.accepts(["json", "html"]) === "html")
            return res
              .status(403)
              .type("html")
              .send(
                "<p>" +
                  message +
                  '</p><a class="shadow-account-entry" href="/v1/api/account/start" hidden>Sign in or link Discord</a><script type="module" src="/v1/api/account/entry.js"></script>',
              );
          return res.status(403).json({ error: message });
        }
      }
      next();
    },
  };
}
