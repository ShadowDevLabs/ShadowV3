// Fixed-window request limits, per client. req.ip is the real client address once index.js trusts its
// proxy. Counts are per process, so with SHADOW_WORKERS=n a client gets up to n × the limit; move to
// Redis if that matters.
import { isIPv6 } from "node:net";

const MAX_TRACKED = 50_000;

/** Who a request counts against: the IP, or for IPv6 its /64 (one connection usually owns a whole /64,
 * so per-address counting would let it use a fresh address for every request). */
export function clientKey(ip) {
  ip = String(ip ?? "").replace(/^::ffff:/, "");
  return isIPv6(ip) ? "6:" + expandV6(ip).slice(0, 4).join(":") : "4:" + ip;
}
function expandV6(ip) {
  const [head, tail = ""] = ip.split("%")[0].split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  return ip.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a;
}

/** `take(key)`: counts one for `key` and says whether it's still within `limit` per `windowMs`. */
export function createLimiter(limit, windowMs = 60_000) {
  const hits = new Map(); // key -> [windowStart, count]
  return {
    take(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (entry && now - entry[0] <= windowMs) return ++entry[1] <= limit;
      if (hits.size >= MAX_TRACKED) {
        // Bounded memory: drop finished windows. Only a flood of live clients clears everyone's count.
        for (const [k, [start]] of hits) if (now - start > windowMs) hits.delete(k);
        if (hits.size >= MAX_TRACKED) hits.clear();
      }
      hits.set(key, [now, 1]);
      return true;
    },
    /** Hands back one `take`, e.g. for an attempt that failed on our side. */
    give(key) {
      const entry = hits.get(key);
      if (entry && entry[1] > 0) entry[1]--;
    },
  };
}

/** Express middleware: at most `perMinute` requests per client (by IP, IPv6 by /64) per window. */
export function rateLimit(perMinute, message = "Too many requests; try again in a minute.", windowMs = 60_000) {
  const limiter = createLimiter(perMinute, windowMs);
  return (req, res, next) => (limiter.take(clientKey(req.ip)) ? next() : res.status(429).json({ error: message }));
}
