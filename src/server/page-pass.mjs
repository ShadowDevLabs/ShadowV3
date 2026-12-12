// Page pass: what a browser must hold before the decoy (decoy.html) hands over the real shell page.
//
// Before this, sending `X-Requested-With: XMLHttpRequest` (or forged `Sec-Fetch-Dest: iframe`) was enough
// to get the real page, so any scraper that read decoy.html's loader could skip the decoy. Now the real
// page also needs a short-lived HttpOnly cookie, minted by POST /v1/api/session after:
//   1. a small SHA-256 proof of work (SHADOW_PASS_BITS leading zero bits, 18 by default: about 260k
//      hashes, solved in a Web Worker while the person is still looking at the decoy), and
//   2. optionally, an invisible Turnstile or hCaptcha token (SHADOW_PASS_CAPTCHA).
// The PoW alone only prices out bulk fetchers (curl, simple crawlers); a headless browser pays it
// easily. The CAPTCHA is what tells a headless browser from a person.
//
// Everything is stateless HMAC so every worker and every mirror sharing SHADOW_PASS_SECRET (or
// SHADOW_UI_SEED) accepts the same challenges and cookies. Challenges and cookies are bound to the
// host and the client's /24 (IPv4) or /64 (IPv6); cookies also to the User-Agent.
import crypto from "node:crypto";
import express from "express";
import { clientKey, createLimiter } from "./ratelimit.js";

const CHALLENGE_TTL = 120_000;

export function leadingZeroBits(buf) {
  let n = 0;
  for (const b of buf) {
    if (b === 0) { n += 8; continue; }
    return n + Math.clz32(b) - 24;
  }
  return n;
}

/** The address range a pass is bound to: IPv4 /24, IPv6 /64 (clientKey already gives the /64). */
export function ipScope(ip) {
  const key = clientKey(ip);
  return key.startsWith("4:") ? key.split(".").slice(0, 3).join(".") : key;
}

const int = (value, fallback, min, max, name) => {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
};

/**
 * Returns null when SHADOW_PAGE_PASS=off. Otherwise { check(req), routes(app), cookieName }.
 * `verifyFetch` and `now` are for tests.
 */
export function createPagePass({ env = process.env, verifyFetch = fetch, now = Date.now } = {}) {
  if (env.SHADOW_PAGE_PASS === "off") return null;
  const secret = env.SHADOW_PASS_SECRET || env.SHADOW_UI_SEED;
  if (!secret) console.warn("[pass] SHADOW_PASS_SECRET and SHADOW_UI_SEED are unset: passes reset on restart and only work with one worker");
  const key = crypto.createHmac("sha256", secret || crypto.randomBytes(32)).update("page-pass").digest();
  const sign = (text) => crypto.createHmac("sha256", key).update(text).digest("base64url").slice(0, 32);
  const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

  const bits = int(env.SHADOW_PASS_BITS, 18, 8, 26, "SHADOW_PASS_BITS");
  const fallbackBits = int(env.SHADOW_PASS_NOCAPTCHA_BITS, 0, 0, 28, "SHADOW_PASS_NOCAPTCHA_BITS");
  const passTtl = int(env.SHADOW_PASS_HOURS, 12, 1, 168, "SHADOW_PASS_HOURS") * 3_600_000;
  const cookieName = env.SHADOW_PASS_COOKIE || "_" + sign("cookie").replace(/[^a-z]/gi, "").slice(0, 6).toLowerCase();
  const failOpen = env.SHADOW_PASS_CAPTCHA_FAIL_OPEN !== "off";

  const provider = env.SHADOW_PASS_CAPTCHA || "off";
  if (!["off", "turnstile", "hcaptcha"].includes(provider)) throw Error("SHADOW_PASS_CAPTCHA must be off, turnstile or hcaptcha");
  const sitekey = provider === "turnstile" ? env.SHADOW_TURNSTILE_SITE_KEY : env.SHADOW_HCAPTCHA_SITE_KEY;
  const captchaSecret = provider === "turnstile" ? env.SHADOW_TURNSTILE_SECRET_KEY : env.SHADOW_HCAPTCHA_SECRET_KEY;
  if (provider !== "off" && !(sitekey && captchaSecret)) throw Error(`SHADOW_PASS_CAPTCHA=${provider} needs that provider's site and secret keys`);

  // Spent challenges, per process. A challenge replayed on another worker within its two minutes only
  // mints another pass for the same address range and host, which it could get anyway.
  const spent = new Map();
  const spend = (salt, exp) => {
    const t = now();
    if (spent.size > 100_000) for (const [s, e] of spent) if (e < t) spent.delete(s);
    if (spent.has(salt)) return false;
    spent.set(salt, exp);
    return true;
  };
  const challengeLimit = createLimiter(60);
  const verifyLimit = createLimiter(30);

  const scopeOf = (req) => `${req.hostname}|${ipScope(req.ip)}`;
  const uaOf = (req) => crypto.createHash("sha256").update(req.get("User-Agent") || "").digest("base64url").slice(0, 16);

  function check(req) {
    const raw = req.cookies?.[cookieName] ?? readCookie(req.headers.cookie, cookieName);
    if (!raw) return false;
    const [exp, sig] = raw.split(".");
    if (!sig || !(Number(exp) > now())) return false;
    return same(sig, sign(`p|${exp}|${scopeOf(req)}|${uaOf(req)}`));
  }

  function issue(req, cap) {
    const exp = now() + CHALLENGE_TTL;
    const need = cap ? bits : fallbackBits || bits;
    const salt = crypto.randomBytes(12).toString("base64url");
    const body = `${exp}.${need}.${cap ? 1 : 0}.${salt}`;
    return { c: `${body}.${sign(`c|${body}|${scopeOf(req)}`)}`, bits: need };
  }

  async function captchaOk(req, token) {
    if (typeof token !== "string" || !token || token.length > 8192) return false;
    const hc = provider === "hcaptcha";
    const body = new URLSearchParams({ secret: captchaSecret, response: token, remoteip: req.ip });
    if (hc) body.set("sitekey", sitekey);
    let verdict;
    try {
      const res = await verifyFetch(hc ? "https://api.hcaptcha.com/siteverify" : "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        { method: "POST", body, signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      verdict = await res.json();
    } catch (err) {
      // A provider outage would otherwise strand everyone on the decoy. The PoW was still paid.
      console.warn(`[pass] ${provider} verification unavailable (${err.message}); ${failOpen ? "accepting on PoW alone" : "refusing"}`);
      return failOpen;
    }
    if (verdict?.success !== true) return false;
    if (!hc && (verdict.action !== "page" || verdict.hostname !== req.hostname)) return false;
    return true;
  }

  function routes(app) {
    app.get("/v1/api/session", (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!challengeLimit.take(clientKey(req.ip))) return res.sendStatus(429);
      if (check(req)) return res.json({ ok: true });
      const wantNoCaptcha = req.query.nocap === "1" && fallbackBits > 0;
      const cap = provider !== "off" && !wantNoCaptcha;
      res.json({
        ...issue(req, cap),
        captcha: cap ? { provider, sitekey } : null,
        fallback: provider !== "off" && fallbackBits > 0,
      });
    });

    app.post("/v1/api/session", express.json({ limit: "12kb" }), async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!verifyLimit.take(clientKey(req.ip))) return res.sendStatus(429);
      const { c, n, t } = req.body ?? {};
      if (typeof c !== "string" || c.length > 200 || typeof n !== "string" || !/^\d{1,16}$/.test(n)) return res.sendStatus(400);
      const parts = c.split(".");
      if (parts.length !== 5) return res.sendStatus(400);
      const [exp, need, cap, salt, sig] = parts;
      if (!same(sig, sign(`c|${exp}.${need}.${cap}.${salt}|${scopeOf(req)}`))) return res.sendStatus(403);
      if (!(Number(exp) > now())) return res.status(403).json({ error: "expired" });
      if (cap === "0" && provider !== "off" && !fallbackBits) return res.sendStatus(403); // fallback switched off since
      const hash = crypto.createHash("sha256").update(`${c}:${n}`).digest();
      if (leadingZeroBits(hash) < Number(need)) return res.sendStatus(403);
      if (!spend(salt, Number(exp))) return res.sendStatus(403);
      if (cap === "1" && !(await captchaOk(req, t))) return res.status(403).json({ error: "captcha" });
      const passExp = now() + passTtl;
      res.cookie(cookieName, `${passExp}.${sign(`p|${passExp}|${scopeOf(req)}|${uaOf(req)}`)}`, {
        httpOnly: true, sameSite: "lax", secure: req.secure, path: "/", maxAge: passTtl,
      });
      res.json({ ok: true });
    });
  }

  return { check, routes, cookieName, bits };
}

function readCookie(header = "", name) {
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
