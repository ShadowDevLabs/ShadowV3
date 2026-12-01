// Fixed-window per-IP request limit (default window: one minute), as Express middleware. req.ip is the real client
// address once index.js trusts its proxy. Counts are per process, so with SHADOW_WORKERS=n a client
// gets up to n × perMinute; move to Redis if that matters.
export function rateLimit(perMinute, message = "Too many requests; try again in a minute.", windowMs = 60_000) {
  const hits = new Map(); // ip -> [windowStart, count]
  return (req, res, next) => {
    const now = Date.now();
    const entry = hits.get(req.ip);
    if (!entry || now - entry[0] > windowMs) hits.set(req.ip, [now, 1]);
    else if (++entry[1] > perMinute) return res.status(429).json({ error: message });
    if (hits.size > 50_000) hits.clear(); // bounded memory; at worst everyone gets a fresh window
    next();
  };
}
