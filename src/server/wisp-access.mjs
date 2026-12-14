import { createHmac, timingSafeEqual } from "node:crypto";

const GRANT = "__Host-shadow-wisp";
const TTL = 600_000;

// Only cookie-backed page passes work on native WebSocket upgrades. Never
// accept a page credential supplied by a script in place of the browser cookie.
function cookie(req, name) {
  const matches = (req.headers.cookie || "").split(";").map(s => s.trim()).filter(s => s.startsWith(name + "="));
  return matches.length === 1 ? matches[0].slice(name.length + 1) : "";
}

export async function wispAccess({ file, pass, secret, now = Date.now }) {
  if (!pass?.cookieName || !pass.check || !secret || secret.length < 32)
    throw new Error("Restricted Wisp requires page verification and a shared CSRF_SECRET of at least 32 characters");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS wisp_hosts (hostname TEXT PRIMARY KEY NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)))");
  const lookup = db.prepare("SELECT 1 FROM wisp_hosts WHERE hostname = ? AND enabled = 1");

  function session(req, ip) {
    const host = req.headers.host?.toLowerCase();
    if (!host || !/^[a-z0-9.-]+$/.test(host) || req.headers.origin !== "https://" + host || !ip) return;
    if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return;
    const value = cookie(req, pass.cookieName);
    if (!value || req.headers["x-shadow-pass"]) return;
    try {
      if (!lookup.get(host) || !pass.check({ headers: req.headers, hostname: host, ip, get: name => req.headers[name.toLowerCase()] })) return;
    } catch { return; }
    return [host, value, req.headers["user-agent"] || ""];
  }

  function sign(purpose, exp, context) {
    return createHmac("sha256", secret).update(JSON.stringify(["wisp-v1", purpose, exp, ...context])).digest("base64url");
  }
  function issue(purpose, context, ttl) {
    const exp = now() + ttl;
    return exp + "." + sign(purpose, exp, context);
  }
  function valid(raw, purpose, context) {
    const match = /^(\d{1,15})\.([\w-]{43})$/.exec(raw || "");
    if (!match || Number(match[1]) <= now()) return false;
    return timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(purpose, Number(match[1]), context)));
  }
  return {
    close: () => db.close(),
    csrf(req, res) {
      res.set("Cache-Control", "private, no-store");
      const context = session(req, req.ip);
      if (!context) return res.sendStatus(403);
      return res.json({ csrfToken: issue("csrf", context, 60_000) });
    },
    grant(req, res) {
      res.set("Cache-Control", "private, no-store");
      const context = session(req, req.ip);
      if (!context || !valid(req.headers["x-csrf-token"], "csrf", context)) return res.sendStatus(403);
      res.cookie(GRANT, issue("grant", context, TTL), {
        httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: TTL,
      });
      return res.sendStatus(204);
    },
    allows(req, ip) {
      const context = session(req, ip);
      return !!context && valid(cookie(req, GRANT), "grant", context);
    },
  };
}
