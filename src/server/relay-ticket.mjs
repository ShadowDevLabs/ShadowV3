// Short-lived signed proof that a browser may open Roblox relay sessions. The HTTP/3 (UDP) relay
// can't see Shadow's cookies, so /v1/api/relay-h3 hands one of these to members whose role allows
// Roblox, and webtransport-shim.js sends it with each session. HMAC-SHA256 over the expiry, with a
// secret shared by every cluster worker (SHADOW_RELAY_SECRET, or data/relay-secret, made once).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function loadSecret(dataDir) {
  if (process.env.SHADOW_RELAY_SECRET) return Buffer.from(process.env.SHADOW_RELAY_SECRET);
  const file = join(dataDir, "relay-secret");
  try {
    return readFileSync(file);
  } catch {}
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(file, randomBytes(32), { flag: "wx", mode: 0o600 });
  } catch {} // another worker made it first
  return readFileSync(file);
}

export function relayTickets({ dataDir, ttl = 30 * 60_000, secret = null, now = Date.now } = {}) {
  const key = secret ?? loadSecret(dataDir);
  const sign = (body) => createHmac("sha256", key).update(body).digest("base64url");
  return {
    ttl,
    issue(feature = "roblox") {
      const body = `${feature}.${now() + ttl}`;
      return `${body}.${sign(body)}`;
    },
    verify(ticket, feature = "roblox") {
      if (typeof ticket !== "string" || ticket.length > 200) return false;
      const parts = ticket.split(".");
      if (parts.length !== 3 || parts[0] !== feature || !(Number(parts[1]) > now())) return false;
      const want = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
      const got = Buffer.from(parts[2]);
      return want.length === got.length && timingSafeEqual(want, got);
    },
  };
}
