// The line in front of Astra cloud games (src/server/astra.mjs), and the demand log behind it.
//
// For now the line is staged, but sized from real traffic: someone joining lands behind about as many
// people as have joined in the last WINDOW seconds, capped at MAX (under ten by default), each moving up
// every STEP seconds, give or take. Fewer than MIN others recently means there isn't a line to form, so
// they go straight in: nobody waits on a quiet server for a slot that was never full. The real numbers
// aren't known yet, so
// every join, start, give-up and session goes to a JSONL log, and /v1/api/play/demand sums it up for
// admins. Once there's a real picture, set the line from it (or turn it off).
//
// The ticket carries its own schedule, signed: any cluster worker can answer for it, and nothing is
// kept in memory. The schedule never leaves the server, so the page only sees its place in line.
//
// Priority (the "cloudPriority" perk, given to Discord roles in the admin panel) skips the line.
//
// Environment:
//   SHADOW_ASTRA_QUEUE=off             no line: everyone starts straight away (still logged)
//   SHADOW_ASTRA_QUEUE_MIN             fewest recent others that make a line; below it, no wait (2)
//   SHADOW_ASTRA_QUEUE_MAX             most people ahead at join (9)
//   SHADOW_ASTRA_QUEUE_WINDOW          seconds of joins that count as "recent" (180)
//   SHADOW_ASTRA_QUEUE_STEP            seconds per person ahead, on average (5)
//   SHADOW_ASTRA_DEMAND_DIR            where the log goes (data/astra), one file per day
//   SHADOW_DEMAND_TZ                   the day and hour the summary groups by (America/Chicago)
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const TICKET_TTL = 2 * 60_000; // how long a ticket stays good once it's at the front

const b64 = (s) => Buffer.from(s).toString("base64url");
const unb64 = (s) => Buffer.from(s, "base64url").toString();

/** Milliseconds from joining until each person ahead has gone: steps of STEP × 0.5–1.5. */
export function schedule(seed, n, stepMs) {
  const out = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    // A fixed, seed-derived jitter per step, so every worker computes the same line.
    const x = Math.imul(seed ^ Math.imul(i + 1, 0x9e3779b1), 0x85ebca6b) >>> 0;
    t += Math.round(stepMs * (0.5 + ((x ^ (x >>> 13)) >>> 0) / 0xffffffff));
    out.push(t);
  }
  return out;
}

/** Where a ticket stands at `now`: people ahead, ms left, and whether it's at the front. */
export function standing(ticket, stepMs, now) {
  const marks = schedule(ticket.s, ticket.n, stepMs);
  const elapsed = now - ticket.at;
  const ahead = marks.filter((m) => m > elapsed).length;
  const end = marks.length ? marks[marks.length - 1] : 0;
  return { ahead, left: Math.max(0, end - elapsed), ready: elapsed >= end, readyAt: ticket.at + end };
}

export function createQueue({
  secret,
  enabled = process.env.SHADOW_ASTRA_QUEUE !== "off",
  min = Number(process.env.SHADOW_ASTRA_QUEUE_MIN ?? 2),
  max = Number(process.env.SHADOW_ASTRA_QUEUE_MAX ?? 9),
  stepMs = (Number(process.env.SHADOW_ASTRA_QUEUE_STEP) || 5) * 1000,
  windowMs = (Number(process.env.SHADOW_ASTRA_QUEUE_WINDOW) || 180) * 1000,
  // Each cluster worker sees about 1/workers of the joins (connections are dealt round-robin).
  workers = Math.max(1, Math.floor(Number(process.env.SHADOW_WORKERS)) || 1),
  now = Date.now,
} = {}) {
  const lo = Math.max(0, Math.floor(min) || 0);
  const hi = Math.max(lo, Math.floor(max) || 0);
  const recent = new Map(); // client -> when it last joined, on this worker
  /** About how many other clients joined the line lately, server-wide. */
  function crowd(c) {
    const cutoff = now() - windowMs;
    let others = 0;
    for (const [k, at] of recent) {
      if (at < cutoff) recent.delete(k);
      else if (k !== c) others++;
    }
    return others * workers;
  }
  const sign = (body) => createHmac("sha256", "cloud-queue:" + secret).update(body).digest("base64url").slice(0, 32);

  function issue(g, c, n) {
    const body = b64(JSON.stringify({ g, c, at: now(), n, s: randomInt(0, 2 ** 31) }));
    return body + "." + sign(body);
  }
  /** The ticket's contents when it's genuine and belongs to this client; null otherwise. */
  function open(raw, c) {
    if (typeof raw !== "string" || raw.length > 400) return null;
    const dot = raw.indexOf(".");
    if (dot < 1) return null;
    const body = raw.slice(0, dot);
    const mac = Buffer.from(raw.slice(dot + 1));
    const want = Buffer.from(sign(body));
    if (mac.length !== want.length || !timingSafeEqual(mac, want)) return null;
    let t;
    try { t = JSON.parse(unb64(body)); } catch { return null; }
    if (!t || t.c !== c || typeof t.at !== "number" || !Number.isInteger(t.n) || t.n < 0 || t.n > 50) return null;
    return t;
  }

  return {
    enabled,
    /** A place in line. Priority (or no line) is at the front straight away. */
    join(g, c, priority) {
      const others = crowd(c);
      recent.set(c, now());
      if (recent.size > 100_000) recent.delete(recent.keys().next().value);
      const n = !enabled || priority || others < lo ? 0 : Math.min(hi, others);
      const t = issue(g, c, n);
      return { t, n, crowd: others, ...standing(open(t, c), stepMs, now()) };
    },
    /** Place in line for a ticket, or null if it's not this client's or has expired. */
    status(raw, c) {
      const t = open(raw, c);
      if (!t) return null;
      const s = standing(t, stepMs, now());
      if (now() > s.readyAt + TICKET_TTL) return null;
      return { ...s, g: t.g, n: t.n, at: t.at };
    },
    /** True when the ticket is at the front, for this game and client, and not expired. */
    redeem(raw, g, c) {
      const s = this.status(raw, c);
      return !!s && s.ready && s.g === g ? s : null;
    },
  };
}

// ---- Demand log ----------------------------------------------------------------------------------

/** Appends events as JSON lines to <dir>/demand-YYYY-MM-DD.jsonl (UTC day), batched per second. */
export function createDemandLog({ dir = process.env.SHADOW_ASTRA_DEMAND_DIR || "data/astra", now = Date.now, worker = 0 } = {}) {
  let pending = [];
  let ready = mkdir(dir, { recursive: true, mode: 0o700 }).catch((e) => console.warn("[astra] demand log:", e.message));
  const fileFor = (ts) => join(dir, `demand-${new Date(ts).toISOString().slice(0, 10)}.jsonl`);
  async function flush() {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    await ready;
    const byFile = new Map();
    for (const e of batch) {
      const f = fileFor(e.ts);
      byFile.set(f, (byFile.get(f) ?? "") + JSON.stringify(e) + "\n");
    }
    // One append per file: O_APPEND keeps lines from different workers whole.
    for (const [f, text] of byFile) await appendFile(f, text, { mode: 0o600 }).catch((e) => console.warn("[astra] demand log:", e.message));
  }
  const timer = setInterval(flush, 1000);
  timer.unref();
  process.once("beforeExit", flush);
  return {
    dir,
    log(e, fields = {}) {
      pending.push({ ts: now(), e, w: worker, ...fields });
      if (pending.length > 500) flush();
    },
    flush,
    async read(days) {
      await flush();
      const out = [];
      for (let i = days - 1; i >= 0; i--) {
        let text;
        try { text = await readFile(fileFor(now() - i * 86_400_000), "utf8"); } catch { continue; }
        for (const line of text.split("\n")) {
          if (!line) continue;
          try { out.push(JSON.parse(line)); } catch {}
        }
      }
      return out;
    },
  };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Most different clients with a session open at once, from session (start, end) spans. */
export function peakConcurrent(spans) {
  // One span per client where theirs overlap, so reconnects and second sockets don't count twice.
  const byClient = new Map();
  for (const { c, from, to } of spans) {
    if (!(to > from)) continue;
    const list = byClient.get(c) ?? [];
    list.push([from, to]);
    byClient.set(c, list);
  }
  const edges = [];
  for (const list of byClient.values()) {
    list.sort((a, b) => a[0] - b[0]);
    let [a, b] = list[0];
    for (const [x, y] of list.slice(1)) {
      if (x <= b) b = Math.max(b, y);
      else { edges.push([a, 1], [b, -1]); [a, b] = [x, y]; }
    }
    edges.push([a, 1], [b, -1]);
  }
  edges.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  let open = 0, peak = 0, at = null;
  for (const [t, d] of edges) {
    open += d;
    if (open > peak) { peak = open; at = t; }
  }
  return { peak, at };
}

/** The demand picture: per day, per hour of day, per game. Times are in `tz`. */
export function summarize(events, tz = process.env.SHADOW_DEMAND_TZ || "America/Chicago") {
  const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" });
  const days = new Map();
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, joins: 0, starts: 0 }));
  const games = new Map();
  const dayOf = (ts) => {
    const k = dayFmt.format(ts);
    let d = days.get(k);
    if (!d) {
      d = { day: k, joins: 0, clients: new Set(), priority: 0, starts: 0, startFailed: 0, gaveUp: 0, gaveUpAhead: [], waits: [], sessions: [], spans: [] };
      days.set(k, d);
    }
    return d;
  };
  for (const e of events) {
    if (typeof e?.ts !== "number") continue;
    const d = dayOf(e.ts);
    const h = hours[Number(hourFmt.format(e.ts)) % 24];
    if (e.e === "join") {
      d.joins++;
      d.clients.add(e.c);
      if (e.prio) d.priority++;
      h.joins++;
      const g = games.get(e.g) ?? { g: e.g, joins: 0, starts: 0 };
      g.joins++;
      games.set(e.g, g);
    } else if (e.e === "start") {
      if (e.ok) {
        d.starts++;
        h.starts++;
        if (typeof e.waited === "number" && !e.prio) d.waits.push(e.waited);
        const g = games.get(e.g);
        if (g) g.starts++;
      } else d.startFailed++;
    } else if (e.e === "leave") {
      d.gaveUp++;
      if (typeof e.ahead === "number") d.gaveUpAhead.push(e.ahead);
    } else if (e.e === "session" && typeof e.from === "number") {
      d.sessions.push(e.ts - e.from);
      d.spans.push({ c: e.c, from: e.from, to: e.ts });
    }
  }
  const sec = (ms) => (ms == null ? null : Math.round(ms / 1000));
  return {
    tz,
    days: [...days.values()].map((d) => {
      const peak = peakConcurrent(d.spans);
      return {
        day: d.day,
        joins: d.joins,
        uniqueClients: d.clients.size,
        priority: d.priority,
        starts: d.starts,
        startFailed: d.startFailed,
        gaveUpInLine: d.gaveUp,
        gaveUpRate: d.joins ? Math.round((d.gaveUp / d.joins) * 1000) / 10 : 0,
        medianAheadWhenGaveUp: median(d.gaveUpAhead),
        medianWaitSec: sec(median(d.waits)),
        sessions: d.sessions.length,
        medianSessionMin: d.sessions.length ? Math.round(median(d.sessions) / 6000) / 10 : null,
        peakConcurrent: peak.peak,
        peakAt: peak.at && new Date(peak.at).toISOString(),
      };
    }),
    byHour: hours,
    topGames: [...games.values()].sort((a, b) => b.joins - a.joins).slice(0, 25),
  };
}
