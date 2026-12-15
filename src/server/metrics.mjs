// Traffic numbers for the admin dashboard (public/assets/js/admin.js, "Traffic"): who has Shadow open
// right now, how that moved over time, and unique visitors per day.
//
// The shell pings /v1/api/presence once a minute while it's open (public/assets/js/presence.js), with
// a random id for that window. From those:
//   users    distinct visitors with Shadow open (a visitor = this day's salted hash of /24 + browser)
//   windows  open Shadow windows (several tabs of Shadow count once each)
//   visible  windows in the foreground
// plus whatever gauges the server adds (open wisp connections, ...). A sample is taken every minute and
// kept for 30 days in SQLite; visitors per day are counted from hashed keys, never stored IPs.
import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const MINUTE = 60_000;
const DAY = 86_400_000;
// A window that hasn't pinged in this long has closed (pings are every 60 s; allow one lost ping).
const STALE = 150_000;

export async function createMetrics({ file, secret = "", keepDays = 30, gauges = {}, now = Date.now, log = console } = {}) {
  const windows = new Map(); // window id -> { at, visitor, host, visible, uid }
  const players = new Map(); // game frame id -> { at, visitor, game } (public/pages/embed, once a minute)
  const labels = new Map(); // game -> its title, as the embed page last reported it
  const listeners = new Set();
  let sessions = 0; // windows first seen since the last sample
  const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
  // A per-day salt (the day is in the hash), so visitor keys can't be joined across days or reversed to
  // an address. From the server's secret when there is one, so a restart doesn't count everyone twice.
  const salt = secret ? crypto.createHmac("sha256", secret).update("metrics").digest("hex") : crypto.randomBytes(16).toString("hex");
  const visitorKey = (scope, ua, t) => crypto.createHash("sha256").update(`${salt}|${dayOf(t)}|${scope}|${ua}`).digest("base64url").slice(0, 16);

  let db = null;
  let put, putVisitor, countVisitors;
  const memory = []; // samples when SQLite isn't available
  const days = new Map(); // day -> Set of visitor keys (no database)
  try {
    const { DatabaseSync } = await import("node:sqlite");
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS samples(t INTEGER PRIMARY KEY, users INTEGER, windows INTEGER, visible INTEGER,
        sessions INTEGER, gauges TEXT);
      CREATE TABLE IF NOT EXISTS visitors(day TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(day, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS game_minutes(day TEXT NOT NULL, game TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 0, peak INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(day, game)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS game_players(day TEXT NOT NULL, game TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(day, game, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS game_labels(game TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS member_days(day TEXT NOT NULL, uid INTEGER NOT NULL, PRIMARY KEY(day, uid)) WITHOUT ROWID;`);
    for (const r of db.prepare("SELECT game, label FROM game_labels").all()) labels.set(r.game, r.label);
    put = db.prepare("INSERT OR REPLACE INTO samples(t,users,windows,visible,sessions,gauges) VALUES(?,?,?,?,?,?)");
    putVisitor = db.prepare("INSERT OR IGNORE INTO visitors(day,key) VALUES(?,?)");
    countVisitors = db.prepare("SELECT day, COUNT(*) AS visitors FROM visitors WHERE day >= ? GROUP BY day ORDER BY day");
  } catch (err) {
    log.warn(`[metrics] SQLite unavailable (${err.message}); keeping traffic numbers in memory only`);
    db = null;
  }

  function prune(t) {
    for (const [id, w] of windows) if (t - w.at > STALE) windows.delete(id);
    for (const [id, p] of players) if (t - p.at > STALE) players.delete(id);
  }
  // Distinct players per game right now, busiest first.
  function playing() {
    const by = new Map();
    for (const p of players.values()) {
      if (!by.has(p.game)) by.set(p.game, new Set());
      by.get(p.game).add(p.visitor);
    }
    return [...by].map(([game, v]) => ({ game, label: labels.get(game) ?? game, players: v.size })).sort((a, b) => b.players - a.players);
  }
  function current(t = now()) {
    prune(t);
    const visitors = new Set(), byHost = new Map(), members = new Set();
    let visible = 0;
    for (const w of windows.values()) {
      visitors.add(w.visitor);
      if (w.uid != null) members.add(w.uid);
      if (w.visible) visible++;
      const h = byHost.get(w.host) ?? { host: w.host, users: new Set(), windows: 0 };
      h.users.add(w.visitor);
      h.windows++;
      byHost.set(w.host, h);
    }
    const g = {};
    for (const [name, read] of Object.entries(gauges)) {
      try { g[name] = read(); } catch { g[name] = null; }
    }
    const games = playing();
    const gamers = new Set([...players.values()].map((p) => p.visitor));
    return {
      at: t, users: visitors.size, windows: windows.size, visible, signedIn: members.size, gaming: gamers.size, ...g,
      games: games.slice(0, 30),
      byHost: [...byHost.values()].map((h) => ({ host: h.host, users: h.users.size, windows: h.windows })).sort((a, b) => b.users - a.users),
    };
  }

  // One sample a minute, on the minute.
  function sample() {
    const t = Math.floor(now() / MINUTE) * MINUTE;
    const c = current();
    const gaugesNow = Object.fromEntries([...Object.keys(gauges), "signedIn", "gaming"].map((k) => [k, c[k]]));
    // A minute of play per player in each game, and each game's busiest minute of the day.
    if (db) {
      try {
        const day = dayOf(t);
        const add = db.prepare(`INSERT INTO game_minutes(day,game,minutes,peak) VALUES(?,?,?,?)
          ON CONFLICT(day,game) DO UPDATE SET minutes = minutes + excluded.minutes, peak = MAX(peak, excluded.peak)`);
        for (const g of c.games) add.run(day, g.game, g.players, g.players);
      } catch (err) {
        log.warn(`[metrics] game write failed (${err.message})`);
      }
    }
    const row = [t, c.users, c.windows, c.visible, sessions, JSON.stringify(gaugesNow)];
    sessions = 0;
    if (db) {
      try {
        put.run(...row);
        db.prepare("DELETE FROM samples WHERE t < ?").run(t - keepDays * DAY);
        db.prepare("DELETE FROM visitors WHERE day < ?").run(dayOf(t - keepDays * DAY));
        db.prepare("DELETE FROM game_minutes WHERE day < ?").run(dayOf(t - keepDays * DAY));
        db.prepare("DELETE FROM game_players WHERE day < ?").run(dayOf(t - keepDays * DAY));
        db.prepare("DELETE FROM member_days WHERE day < ?").run(dayOf(t - keepDays * DAY));
      } catch (err) {
        log.warn(`[metrics] write failed (${err.message})`);
      }
    } else {
      memory.push(row);
      while (memory.length && memory[0][0] < t - keepDays * DAY) memory.shift();
    }
  }
  const sampler = setInterval(sample, MINUTE);
  sampler.unref?.();
  // Live numbers for open dashboards, every 10 seconds.
  const ticker = setInterval(() => {
    if (!listeners.size) return;
    const row = current();
    for (const fn of listeners) {
      try { fn({ type: "metrics", row }); } catch { listeners.delete(fn); }
    }
  }, 10_000);
  ticker.unref?.();

  return {
    /** A ping from an open shell window. */
    ping({ id, scope, ua, host, visible, uid = null }) {
      if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id)) return false;
      const t = now();
      if (!windows.has(id)) {
        if (windows.size >= 200_000) return false; // someone flooding made-up ids
        sessions++;
      }
      const visitor = visitorKey(scope, ua, t);
      windows.set(id, { at: t, visitor, host: String(host ?? "").slice(0, 120), visible: !!visible, uid });
      const day = dayOf(t);
      if (db) {
        try { putVisitor.run(day, visitor); } catch {}
        if (uid != null) try { db.prepare("INSERT OR IGNORE INTO member_days(day,uid) VALUES(?,?)").run(day, uid); } catch {}
      } else {
        if (!days.has(day)) days.set(day, new Set());
        days.get(day).add(visitor);
      }
      return true;
    },
    /** A ping from a game's page (public/pages/embed) while the game is on screen. */
    game({ id, scope, ua, game, label }) {
      if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id) || typeof game !== "string" || !game || game.length > 200) return false;
      if (!players.has(id) && players.size >= 200_000) return false;
      const t = now();
      const visitor = visitorKey(scope, ua, t);
      players.set(id, { at: t, visitor, game });
      const name = String(label || "").slice(0, 120);
      if (name && labels.get(game) !== name) {
        labels.set(game, name);
        try { db?.prepare("INSERT OR REPLACE INTO game_labels(game,label) VALUES(?,?)").run(game, name); } catch {}
      }
      try { db?.prepare("INSERT OR IGNORE INTO game_players(day,game,key) VALUES(?,?,?)").run(dayOf(t), game, visitor); } catch {}
      return true;
    },
    /** A window that's closing says so, so it stops counting at once. */
    leave(id) {
      windows.delete(id);
    },
    current,
    /** For the dashboard: the numbers now, the range as at most ~240 points, peaks and visitors per day. */
    report(hours = 24) {
      const t = now();
      const since = t - hours * 3_600_000;
      const rows = db
        ? db.prepare("SELECT t, users, windows, visible, sessions, gauges FROM samples WHERE t >= ? ORDER BY t").all(since)
        : memory.filter((r) => r[0] >= since).map(([t, users, windows, visible, sessions, gauges]) => ({ t, users, windows, visible, sessions, gauges }));
      // Buckets keep each one's busiest minute (a peak shouldn't average away) and add up new sessions.
      const step = Math.max(MINUTE, Math.ceil((hours * 3_600_000) / 240 / MINUTE) * MINUTE);
      const buckets = new Map();
      let peak = null;
      for (const r of rows) {
        const g = JSON.parse(r.gauges || "{}");
        const k = Math.floor(r.t / step) * step;
        const b = buckets.get(k) ?? { t: k, users: 0, windows: 0, visible: 0, sessions: 0, wisp: 0, signedIn: 0, gaming: 0 };
        b.signedIn = Math.max(b.signedIn, g.signedIn ?? 0);
        b.gaming = Math.max(b.gaming, g.gaming ?? 0);
        b.users = Math.max(b.users, r.users);
        b.windows = Math.max(b.windows, r.windows);
        b.visible = Math.max(b.visible, r.visible);
        b.wisp = Math.max(b.wisp, g.wisp ?? 0);
        b.sessions += r.sessions;
        buckets.set(k, b);
        if (!peak || r.users > peak.users) peak = { users: r.users, at: r.t };
      }
      const startOfDay = Date.parse(dayOf(t) + "T00:00:00Z");
      const today = db
        ? db.prepare("SELECT users, t FROM samples WHERE t >= ? ORDER BY users DESC LIMIT 1").get(startOfDay)
        : memory.filter((r) => r[0] >= startOfDay).reduce((best, r) => (!best || r[1] > best.users ? { users: r[1], t: r[0] } : best), null);
      const from = dayOf(t - (keepDays - 1) * DAY);
      const visitors = db
        ? countVisitors.all(from)
        : [...days].filter(([d]) => d >= from).map(([day, keys]) => ({ day, visitors: keys.size }));
      // Games over the range's days: minutes played, the busiest minute, and players (distinct per day,
      // added up across days, since visitor keys change daily).
      const fromDay = dayOf(since);
      const games = db
        ? db.prepare(`SELECT m.game, SUM(m.minutes) minutes, MAX(m.peak) peak,
              (SELECT COUNT(*) FROM game_players p WHERE p.game = m.game AND p.day >= ?) players
            FROM game_minutes m WHERE m.day >= ? GROUP BY m.game ORDER BY minutes DESC LIMIT 40`).all(fromDay, fromDay)
            .map((r) => ({ ...r, label: labels.get(r.game) ?? r.game }))
        : [];
      const gameDays = db
        ? db.prepare("SELECT day, SUM(minutes) minutes FROM game_minutes WHERE day >= ? GROUP BY day ORDER BY day").all(dayOf(t - (keepDays - 1) * DAY))
        : [];
      const memberDays = db ? db.prepare("SELECT day, COUNT(*) members FROM member_days WHERE day >= ? GROUP BY day ORDER BY day").all(from) : [];
      return {
        now: current(t),
        games,
        memberDays,
        gameDays,
        step,
        series: [...buckets.values()],
        peak,
        peakToday: today ? { users: today.users, at: today.t } : null,
        sessions: rows.reduce((s, r) => s + r.sessions, 0),
        visitors,
      };
    },
    /** Calls fn({ type: "metrics", row }) every 10 s with the numbers now; returns an unsubscribe. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      clearInterval(sampler);
      clearInterval(ticker);
      db?.close();
    },
    _sample: sample, // tests
  };
}
