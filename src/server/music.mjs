// Music (shadow://music): sign in with Spotify or Apple Music and play from your own library, or use
// the free sources (YouTube through Shadow's Invidious, and Audius) with no account at all.
//
// Spotify only accepts redirect URIs registered ahead of time, and Shadow answers on thousands of
// mirror domains. So every Spotify sign-in goes through ONE auth origin (SHADOW_MUSIC_AUTH_ORIGIN,
// default SHADOW_ACCOUNT_ORIGIN): the mirror opens a pop-up at
//   <auth origin>/v1/api/music/spotify/login?return=<mirror origin>
// which sends it to Spotify, back to <auth origin>/v1/api/music/spotify/callback, and from there
// to <mirror origin>/v1/api/music/done#<tokens>. That last page is on the mirror's own origin, so
// it hands the tokens to the Shadow tab through localStorage/BroadcastChannel, which still works
// when Spotify's Cross-Origin-Opener-Policy has cut the pop-up off from window.opener.
// The state parameter is HMAC-signed (no server memory), so it works across workers and servers.
// The client secret never leaves the server: code exchange and refreshes happen here.
//
// Apple Music needs no redirect URI (MusicKit runs its own sign-in window); the server only mints
// the developer token from your MusicKit key.
//
// Environment:
//   SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET   enables Spotify. Register
//                                               <auth origin>/v1/api/music/spotify/callback in the app.
//   SHADOW_MUSIC_AUTH_ORIGIN                    https://phantom.lol (defaults to SHADOW_ACCOUNT_ORIGIN,
//                                               else the host the sign-in started on)
//   APPLE_MUSIC_TEAM_ID / APPLE_MUSIC_KEY_ID    enables Apple Music, with the MusicKit private key in
//   APPLE_MUSIC_PRIVATE_KEY (PEM, \n allowed) or APPLE_MUSIC_PRIVATE_KEY_FILE
//   SHADOW_MUSIC_SECRET                         signs the state (defaults to one derived from the Spotify secret)
//   AUDIUS_API_BASE / AUDIUS_APP_NAME           https://api.audius.co/v1 / "shadow"; SHADOW_AUDIUS=off hides it
import express from "express";
import { createHash, createHmac, createPrivateKey, randomBytes, sign, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { rateLimit } from "./ratelimit.js";

export const SPOTIFY_SCOPES = [
  "streaming",
  "user-read-email",
  "user-read-private",
  "user-library-read",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-read-playback-state",
  "user-modify-playback-state",
].join(" ");

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const STATE_TTL = 10 * 60_000;

/** "https://host[:port]" for a valid http(s) origin, else null. */
export function cleanOrigin(value) {
  try {
    const u = new URL(String(value ?? ""));
    if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function signState(secret, payload, now = Date.now()) {
  const body = b64url(JSON.stringify({ ...payload, n: b64url(randomBytes(9)), e: now + STATE_TTL }));
  return body + "." + b64url(createHmac("sha256", secret).update(body).digest());
}

export function readState(secret, state, now = Date.now()) {
  const [body, mac] = String(state ?? "").split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    return data.e > now ? data : null;
  } catch {
    return null;
  }
}

/** Apple Music developer token: an ES256 JWT signed with the MusicKit key. */
export function appleDeveloperToken({ teamId, keyId, privateKey, ttlSeconds = 7 * 86400, now = Date.now() }) {
  const iat = Math.floor(now / 1000);
  const head = b64url(JSON.stringify({ alg: "ES256", kid: keyId }));
  const body = b64url(JSON.stringify({ iss: teamId, iat, exp: iat + ttlSeconds }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64url(sig)}`;
}

/** The page the auth origin sends the pop-up back to, on the mirror. Hands over the result and closes. */
const DONE_PAGE = `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Music</title>
<body style="font:15px system-ui;background:#111;color:#ddd;display:grid;place-items:center;height:100vh;margin:0">
<p id="m">Finishing sign-in…</p><script>
(function () {
  var p = new URLSearchParams(location.hash.slice(1)), msg = { type: "shadow-music-auth", provider: p.get("provider") };
  if (p.get("error")) msg.error = p.get("error");
  else { try { msg.tokens = JSON.parse(atob(p.get("t").replace(/-/g, "+").replace(/_/g, "/"))); } catch (e) { msg.error = "bad_response"; } }
  history.replaceState(null, "", location.pathname);
  msg.at = Date.now();
  try { localStorage.setItem("shadow-music-auth", JSON.stringify(msg)); } catch (e) {}
  try { new BroadcastChannel("shadow-music").postMessage(msg); } catch (e) {}
  try { window.opener && window.opener.postMessage(msg, location.origin); } catch (e) {}
  document.getElementById("m").textContent = msg.error ? "Sign-in didn't finish (" + msg.error + "). You can close this window." : "Signed in. You can close this window.";
  setTimeout(function () { window.close(); }, msg.error ? 4000 : 400);
})();
</script>`;

/**
 * @param {object} opts
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {(origin: string) => boolean | Promise<boolean>} opts.allowReturn  whether a mirror origin is Shadow's
 * @param {boolean} [opts.invidious]  whether Shadow's own Invidious is running (the YouTube source)
 * @param {typeof fetch} [opts.fetchImpl]
 */
export function musicRouter({ env = process.env, allowReturn, invidious = false, fetchImpl = fetch } = {}) {
  const router = express.Router();
  const spotify = env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET ? { id: env.SPOTIFY_CLIENT_ID, secret: env.SPOTIFY_CLIENT_SECRET } : null;
  const authOrigin = cleanOrigin(env.SHADOW_MUSIC_AUTH_ORIGIN) || cleanOrigin(env.SHADOW_ACCOUNT_ORIGIN);
  const stateSecret = env.SHADOW_MUSIC_SECRET || (spotify ? createHash("sha256").update("shadow-music-state:" + spotify.secret).digest() : randomBytes(32));

  let applePem = env.APPLE_MUSIC_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!applePem && env.APPLE_MUSIC_PRIVATE_KEY_FILE) {
    try {
      applePem = readFileSync(env.APPLE_MUSIC_PRIVATE_KEY_FILE, "utf8");
    } catch (e) {
      console.error("[music] can't read APPLE_MUSIC_PRIVATE_KEY_FILE:", e.message);
    }
  }
  let apple = null;
  if (env.APPLE_MUSIC_TEAM_ID && env.APPLE_MUSIC_KEY_ID && applePem) {
    try {
      apple = { teamId: env.APPLE_MUSIC_TEAM_ID, keyId: env.APPLE_MUSIC_KEY_ID, privateKey: createPrivateKey(applePem) };
    } catch (e) {
      console.error("[music] Apple Music key isn't a valid PEM private key:", e.message);
    }
  }
  let appleCached = null; // { token, until }

  const audiusOn = env.SHADOW_AUDIUS !== "off";
  const audiusBase = (env.AUDIUS_API_BASE || "https://api.audius.co/v1").replace(/\/$/, "");
  const audiusApp = env.AUDIUS_APP_NAME || "shadow";

  const host = (req) => String(req.headers.host || "").toLowerCase();
  const hereOrigin = (req) => cleanOrigin(`${req.protocol === "http" && /^(localhost|127\.)/.test(host(req)) ? "http" : "https"}://${host(req)}`);
  const signInOrigin = (req) => authOrigin || hereOrigin(req);
  const redirectUri = (origin) => `${origin}/v1/api/music/spotify/callback`;
  const okReturn = async (origin, req) => !!origin && (origin === signInOrigin(req) || origin === hereOrigin(req) || !!(await allowReturn?.(origin)));
  const doneUrl = (ret, fragment) => `${ret}/v1/api/music/done#${new URLSearchParams(fragment)}`;

  router.get("/config", (req, res) => {
    res.set("Cache-Control", "no-store").json({
      spotify: spotify ? { clientId: spotify.id, scopes: SPOTIFY_SCOPES } : null,
      apple: !!apple,
      audius: audiusOn,
      youtube: !!invidious,
    });
  });

  // The page the sign-in pop-up ends on, served on every mirror.
  router.get("/done", (_req, res) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).type("html").send(DONE_PAGE);
  });

  // ---- Spotify ----------------------------------------------------------------------------------
  router.get("/spotify/login", rateLimit(30), async (req, res) => {
    if (!spotify) return res.status(404).send("Spotify isn't set up on this server.");
    const ret = cleanOrigin(req.query.return) || hereOrigin(req);
    const start = signInOrigin(req);
    // Started on a mirror: bounce to the auth origin first, so the redirect URI is the registered one.
    if (start && start !== hereOrigin(req)) {
      return res.redirect(`${start}/v1/api/music/spotify/login?return=${encodeURIComponent(ret)}`);
    }
    if (!(await okReturn(ret, req))) return res.status(400).send("That site isn't a Shadow mirror.");
    const params = new URLSearchParams({
      response_type: "code",
      client_id: spotify.id,
      scope: SPOTIFY_SCOPES,
      redirect_uri: redirectUri(start),
      state: signState(stateSecret, { r: ret }),
      show_dialog: req.query.switch ? "true" : "false",
    });
    res.set("Cache-Control", "no-store").redirect(`https://accounts.spotify.com/authorize?${params}`);
  });

  const spotifyToken = async (form) => {
    const r = await fetchImpl("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + Buffer.from(`${spotify.id}:${spotify.secret}`).toString("base64"),
      },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      const err = new Error(data.error_description || data.error || `HTTP ${r.status}`);
      err.code = data.error || "token_error";
      throw err;
    }
    return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in ?? 3600) * 1000, scope: data.scope };
  };

  router.get("/spotify/callback", rateLimit(30), async (req, res) => {
    const state = readState(stateSecret, req.query.state);
    if (!spotify || !state) return res.status(400).send("This sign-in link expired. Close this window and try again.");
    const ret = state.r;
    if (req.query.error) return res.redirect(doneUrl(ret, { provider: "spotify", error: String(req.query.error).slice(0, 40) }));
    try {
      const tokens = await spotifyToken({ grant_type: "authorization_code", code: String(req.query.code ?? ""), redirect_uri: redirectUri(signInOrigin(req)) });
      res.set("Cache-Control", "no-store").redirect(doneUrl(ret, { provider: "spotify", t: b64url(JSON.stringify(tokens)) }));
    } catch (e) {
      console.warn("[music] spotify code exchange:", e.message);
      res.redirect(doneUrl(ret, { provider: "spotify", error: e.code || "token_error" }));
    }
  });

  router.post("/spotify/refresh", rateLimit(60), express.json({ limit: "4kb" }), async (req, res) => {
    if (!spotify) return res.status(404).json({ error: "spotify_off" });
    const refresh = String(req.body?.refresh_token ?? "");
    if (!refresh || refresh.length > 1000) return res.status(400).json({ error: "no_refresh_token" });
    try {
      const tokens = await spotifyToken({ grant_type: "refresh_token", refresh_token: refresh });
      res.set("Cache-Control", "no-store").json({ ...tokens, refresh_token: tokens.refresh_token || refresh });
    } catch (e) {
      res.status(e.code === "invalid_grant" ? 401 : 502).json({ error: e.code || "refresh_failed" });
    }
  });

  // ---- Apple Music ------------------------------------------------------------------------------
  router.get("/apple/token", rateLimit(60), (_req, res) => {
    if (!apple) return res.status(404).json({ error: "apple_off" });
    if (!appleCached || appleCached.until < Date.now()) {
      appleCached = { token: appleDeveloperToken(apple), until: Date.now() + 6 * 86400_000 };
    }
    res.set("Cache-Control", "private, max-age=3600").json({ token: appleCached.token });
  });

  // ---- Audius (free, open catalog), proxied so filters that block audius.co don't matter ----------
  const audiusTrack = (t) => ({
    id: String(t.id),
    title: t.title,
    artist: t.user?.name || t.user?.handle || "",
    duration: t.duration ?? 0,
    art: t.artwork?.["480x480"] || t.artwork?.["150x150"] || null,
  });
  const audiusJson = async (path, params) => {
    const r = await fetchImpl(`${audiusBase}${path}?${new URLSearchParams({ ...params, app_name: audiusApp })}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!r.ok) throw new Error(`Audius HTTP ${r.status}`);
    return (await r.json()).data ?? [];
  };
  router.get("/audius/search", rateLimit(120), async (req, res) => {
    if (!audiusOn) return res.status(404).json({ error: "audius_off" });
    const q = String(req.query.q ?? "").trim().slice(0, 120);
    try {
      const data = q ? await audiusJson("/tracks/search", { query: q, limit: "30" }) : await audiusJson("/tracks/trending", { limit: "30" });
      res.set("Cache-Control", "public, max-age=300").json({ tracks: data.filter((t) => t.is_streamable !== false).map(audiusTrack) });
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });
  router.get("/audius/stream/:id", rateLimit(240), async (req, res) => {
    if (!audiusOn || !/^[\w-]{1,32}$/.test(req.params.id)) return res.sendStatus(404);
    const ctrl = new AbortController();
    req.on("close", () => ctrl.abort());
    try {
      const headers = {};
      if (req.headers.range) headers.Range = req.headers.range;
      const r = await fetchImpl(`${audiusBase}/tracks/${req.params.id}/stream?app_name=${encodeURIComponent(audiusApp)}`, { headers, signal: ctrl.signal, redirect: "follow" });
      if (!r.ok && r.status !== 206) return res.sendStatus(r.status === 404 ? 404 : 502);
      res.status(r.status);
      for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
        const v = r.headers.get(h);
        if (v) res.set(h, v);
      }
      res.set("Cache-Control", "private, max-age=3600");
      Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(res);
    } catch (e) {
      if (!res.headersSent) res.sendStatus(502);
    }
  });

  return router;
}
