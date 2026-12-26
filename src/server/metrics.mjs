// Traffic numbers for the admin dashboard (public/assets/js/admin.js: Traffic, Games, Members): who
// has Shadow open right now, what they're playing, how that moved over time, visitors per day.
//
// The shell pings /v1/api/presence once a minute while it's open (public/assets/js/presence.js) with a
// random id for that window; a game's page pings /v1/api/presence/game while the game is on screen.
//   users     distinct visitors with Shadow open (a visitor = this day's salted hash of /24 + browser)
//   windows   open Shadow windows; visible = those in the foreground
//   signedIn  distinct signed-in members among them
//   gaming    distinct visitors with a game on screen
// plus gauges the server adds (open wisp connections, ...).
//
// Everything lives in one SQLite file, so with SHADOW_WORKERS > 1 every worker sees the same numbers:
// each worker writes the pings it receives and its own gauges; one worker (`sampler`) takes the
// once-a-minute samples kept for 30 days. Visitors are counted from hashed keys, never stored IPs.
import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const MINUTE = 60_000;
const DAY = 86_400_000;
// A window that hasn't pinged in this long has closed (pings are every 60 s; allow one lost ping).
const STALE = 150_000;
const EMPTY_NOW = { users: 0, windows: 0, visible: 0, signedIn: 0, gaming: 0, games: [], byHost: [] };

export async function createMetrics({ file, secret = "", keepDays = 30, gauges = {}, sampler = true, worker = 0, now = Date.now, log = console } = {}) {
  const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
  // The day is in the hash, so keys can't be joined across days or reversed to an address. From the
  // server's secret when there is one, so workers agree and a restart doesn't count everyone twice.
  const salt = secret ? crypto.createHmac("sha256", secret).update("metrics").digest("hex") : crypto.randomBytes(16).toString("hex");
  if (!secret && worker) log.warn("[metrics] no SHADOW_PASS_SECRET/SHADOW_UI_SEED: workers hash visitors differently, so people count once per worker");
  const visitorKey = (scope, ua, t) => crypto.createHash("sha256").update(`${salt}|${dayOf(t)}|${scope}|${ua}`).digest("base64url").slice(0, 16);
  const listeners = new Set();

  let db;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS samples(t INTEGER PRIMARY KEY, users INTEGER, windows INTEGER, visible INTEGER,
        sessions INTEGER, gauges TEXT);
      CREATE TABLE IF NOT EXISTS visitors(day TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(day, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS live_windows(id TEXT PRIMARY KEY, first INTEGER NOT NULL, at INTEGER NOT NULL, visitor TEXT NOT NULL,
        host TEXT, visible INTEGER NOT NULL DEFAULT 0, uid INTEGER);
      CREATE INDEX IF NOT EXISTS live_windows_at ON live_windows(at);
      CREATE TABLE IF NOT EXISTS live_players(id TEXT PRIMARY KEY, at INTEGER NOT NULL, visitor TEXT NOT NULL, game TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS live_players_at ON live_players(at);
      CREATE TABLE IF NOT EXISTS live_gauges(worker INTEGER NOT NULL, name TEXT NOT NULL, value REAL, at INTEGER NOT NULL,
        PRIMARY KEY(worker, name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS game_minutes(day TEXT NOT NULL, game TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 0, peak INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(day, game)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS game_players(day TEXT NOT NULL, game TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(day, game, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS game_labels(game TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS member_days(day TEXT NOT NULL, uid INTEGER NOT NULL, PRIMARY KEY(day, uid)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sightings(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, host TEXT, path TEXT,
        ua TEXT, ip TEXT, ip_scope TEXT);
      CREATE INDEX IF NOT EXISTS sightings_at ON sightings(at);`);
  } catch (err) {
    log.warn(`[metrics] SQLite unavailable (${err.message}); the dashboard's traffic numbers are off`);
    db = null;
  }
  if (!db) {
    return {
      ping: () => false, game: () => false, leave() {}, current: () => ({ at: now(), ...EMPTY_NOW }),
      report: () => ({ now: { at: now(), ...EMPTY_NOW }, games: [], gameDays: [], memberDays: [], step: MINUTE, series: [], peak: null, peakToday: null, sessions: 0, visitors: [] }),
      subscribe: () => () => {}, close() {}, _sample() {}, _gauges() {}, sighting() {},
    };
  }
  const q = (sql) => db.prepare(sql);
  const st = {
    window: q(`INSERT INTO live_windows(id,first,at,visitor,host,visible,uid) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET at=excluded.at, visitor=excluded.visitor, host=excluded.host, visible=excluded.visible, uid=excluded.uid`),
    leave: q("DELETE FROM live_windows WHERE id = ?"),
    player: q("INSERT INTO live_players(id,at,visitor,game) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at, visitor=excluded.visitor, game=excluded.game"),
    visitor: q("INSERT OR IGNORE INTO visitors(day,key) VALUES(?,?)"),
    member: q("INSERT OR IGNORE INTO member_days(day,uid) VALUES(?,?)"),
    gamePlayer: q("INSERT OR IGNORE INTO game_players(day,game,key) VALUES(?,?,?)"),
    label: q("INSERT INTO game_labels(game,label) VALUES(?,?) ON CONFLICT(game) DO UPDATE SET label=excluded.label WHERE label <> excluded.label"),
    gauge: q("INSERT OR REPLACE INTO live_gauges(worker,name,value,at) VALUES(?,?,?,?)"),
  };

  // This worker's gauges, every 10 s; the rows of a worker that stopped go stale and stop counting.
  function writeGauges() {
    const t = now();
    for (const [name, read] of Object.entries(gauges)) {
      let v = null;
      try { v = Number(read()); } catch {}
      try { st.gauge.run(worker, name, Number.isFinite(v) ? v : null, t); } catch {}
    }
  }

  function current(t = now()) {
    try {
      q("DELETE FROM live_windows WHERE at < ?").run(t - STALE);
      q("DELETE FROM live_players WHERE at < ?").run(t - STALE);
    } catch {}
    const w = q(`SELECT COUNT(*) windows, COUNT(DISTINCT visitor) users, COALESCE(SUM(visible),0) visible,
      COUNT(DISTINCT uid) signedIn FROM live_windows`).get();
    const byHost = q(`SELECT host, COUNT(DISTINCT visitor) users, COUNT(*) windows FROM live_windows
      GROUP BY host ORDER BY users DESC LIMIT 50`).all();
    const gaming = q("SELECT COUNT(DISTINCT visitor) n FROM live_players").get().n;
    const games = q(`SELECT p.game, COALESCE(l.label, p.game) label, COUNT(DISTINCT p.visitor) players FROM live_players p
      LEFT JOIN game_labels l ON l.game = p.game GROUP BY p.game ORDER BY players DESC LIMIT 30`).all();
    const g = {};
    for (const name of Object.keys(gauges)) g[name] = 0;
    for (const r of q("SELECT name, SUM(value) v FROM live_gauges WHERE at >= ? GROUP BY name").all(t - 30_000)) g[r.name] = r.v;
    return { at: t, users: w.users, windows: w.windows, visible: w.visible, signedIn: w.signedIn, gaming, ...g, games, byHost };
  }

  // One sample a minute, by one worker.
  let lastSample = now();
  function sample() {
    const t = Math.floor(now() / MINUTE) * MINUTE;
    writeGauges();
    const c = current();
    const sessions = q("SELECT COUNT(*) n FROM live_windows WHERE first >= ?").get(lastSample).n;
    lastSample = now();
    const gaugesNow = Object.fromEntries([...Object.keys(gauges), "signedIn", "gaming"].map((k) => [k, c[k] ?? null]));
    try {
      q("INSERT OR REPLACE INTO samples(t,users,windows,visible,sessions,gauges) VALUES(?,?,?,?,?,?)")
        .run(t, c.users, c.windows, c.visible, sessions, JSON.stringify(gaugesNow));
      // A minute of play per player in each game, and each game's busiest minute of the day.
      const day = dayOf(t);
      const add = q(`INSERT INTO game_minutes(day,game,minutes,peak) VALUES(?,?,?,?)
        ON CONFLICT(day,game) DO UPDATE SET minutes = minutes + excluded.minutes, peak = MAX(peak, excluded.peak)`);
      for (const g of c.games) add.run(day, g.game, g.players, g.players);
      const old = t - keepDays * DAY;
      q("DELETE FROM samples WHERE t < ?").run(old);
      for (const table of ["visitors", "game_minutes", "game_players", "member_days"]) q(`DELETE FROM ${table} WHERE day < ?`).run(dayOf(old));
      q("DELETE FROM live_gauges WHERE at < ?").run(t - 10 * MINUTE);
    } catch (err) {
      log.warn(`[metrics] sample failed (${err.message})`);
    }
  }
  writeGauges();
  const timers = [setInterval(writeGauges, 10_000)];
  if (sampler) timers.push(setInterval(sample, MINUTE));
  // Live numbers for this worker's open dashboards, every 10 seconds, and any new sightings (from any
  // worker, so read from the table) as alerts.
  let lastSighting = q("SELECT COALESCE(MAX(id), 0) n FROM sightings").get().n;
  const send = (event) => {
    for (const fn of listeners) {
      try { fn(event); } catch { listeners.delete(fn); }
    }
  };
  timers.push(setInterval(() => {
    let fresh = [];
    try { fresh = q("SELECT * FROM sightings WHERE id > ? ORDER BY id LIMIT 50").all(lastSighting); } catch {}
    if (fresh.length) lastSighting = fresh.at(-1).id;
    if (!listeners.size) return;
    for (const row of fresh) send({ type: "alert", row });
    let row;
    try { row = current(); } catch { return; }
    send({ type: "metrics", row });
  }, 10_000));
  timers.forEach((t) => t.unref?.());

  const validId = (id) => typeof id === "string" && /^[\w-]{8,64}$/.test(id);
  // Someone posting made-up ids can't grow the live tables without bound.
  const roomFor = (table, id) => q(`SELECT COUNT(*) n FROM ${table}`).get().n < 200_000 || !!q(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);

  return {
    /** A ping from an open shell window. */
    ping({ id, scope, ua, host, visible, uid = null }) {
      if (!validId(id)) return false;
      const t = now();
      const visitor = visitorKey(scope, ua, t);
      try {
        if (!roomFor("live_windows", id)) return false;
        st.window.run(id, t, t, visitor, String(host ?? "").slice(0, 120), visible ? 1 : 0, uid);
        st.visitor.run(dayOf(t), visitor);
        if (uid != null) st.member.run(dayOf(t), uid);
      } catch (err) {
        log.warn(`[metrics] ping failed (${err.message})`);
        return false;
      }
      return true;
    },
    /** A ping from a game's page (public/pages/embed) while the game is on screen. */
    game({ id, scope, ua, game, label }) {
      if (!validId(id) || typeof game !== "string" || !game || game.length > 200) return false;
      const t = now();
      const visitor = visitorKey(scope, ua, t);
      try {
        if (!roomFor("live_players", id)) return false;
        st.player.run(id, t, visitor, game);
        st.gamePlayer.run(dayOf(t), game, visitor);
        const name = String(label || "").slice(0, 120);
        if (name) st.label.run(game, name);
      } catch (err) {
        log.warn(`[metrics] game ping failed (${err.message})`);
        return false;
      }
      return true;
    },
    /**
     * A request from a user agent worth knowing about (a filter's crawler): logged for the dashboard,
     * which raises an alert. Nothing else happens to the request. One row per address and path a minute.
     */
    sighting({ kind, host, path, ua, ip, scope }) {
      const t = now();
      try {
        const seen = q("SELECT 1 FROM sightings WHERE ip = ? AND path = ? AND at > ?").get(String(ip ?? ""), String(path ?? "").slice(0, 300), t - MINUTE);
        if (seen) return false;
        q("INSERT INTO sightings(at,kind,host,path,ua,ip,ip_scope) VALUES(?,?,?,?,?,?,?)")
          .run(t, String(kind), String(host ?? "").slice(0, 120), String(path ?? "").slice(0, 300), String(ua ?? "").slice(0, 512), String(ip ?? ""), scope ?? null);
        q("DELETE FROM sightings WHERE at < ?").run(t - 90 * DAY);
      } catch (err) {
        log.warn(`[metrics] sighting failed (${err.message})`);
        return false;
      }
      return true;
    },
    /** A window that's closing says so, so it stops counting at once. */
    leave(id) {
      if (validId(id)) try { st.leave.run(id); } catch {}
    },
    current,
    /** For the dashboard: the numbers now, the range as at most ~240 points, peaks, games, visitors per day. */
    report(hours = 24) {
      const t = now();
      const since = t - hours * 3_600_000;
      const rows = q("SELECT t, users, windows, visible, sessions, gauges FROM samples WHERE t >= ? ORDER BY t").all(since);
      // Buckets keep each one's busiest minute (a peak shouldn't average away) and add up new windows.
      const step = Math.max(MINUTE, Math.ceil((hours * 3_600_000) / 240 / MINUTE) * MINUTE);
      const buckets = new Map();
      let peak = null;
      for (const r of rows) {
        let g = {};
        try { g = JSON.parse(r.gauges || "{}"); } catch {}
        const k = Math.floor(r.t / step) * step;
        const b = buckets.get(k) ?? { t: k, users: 0, windows: 0, visible: 0, sessions: 0, wisp: 0, signedIn: 0, gaming: 0 };
        b.users = Math.max(b.users, r.users);
        b.windows = Math.max(b.windows, r.windows);
        b.visible = Math.max(b.visible, r.visible);
        b.wisp = Math.max(b.wisp, g.wisp ?? 0);
        b.signedIn = Math.max(b.signedIn, g.signedIn ?? 0);
        b.gaming = Math.max(b.gaming, g.gaming ?? 0);
        b.sessions += r.sessions;
        buckets.set(k, b);
        if (!peak || r.users > peak.users) peak = { users: r.users, at: r.t };
      }
      const today = q("SELECT users, t FROM samples WHERE t >= ? ORDER BY users DESC LIMIT 1").get(Date.parse(dayOf(t) + "T00:00:00Z"));
      const from = dayOf(t - (keepDays - 1) * DAY);
      // Games over the range's days: minutes played, the busiest minute, and players (distinct per day,
      // added up across days, since visitor keys change daily).
      const fromDay = dayOf(since);
      const games = q(`SELECT m.game, COALESCE(l.label, m.game) label, SUM(m.minutes) minutes, MAX(m.peak) peak,
          (SELECT COUNT(*) FROM game_players p WHERE p.game = m.game AND p.day >= ?) players
        FROM game_minutes m LEFT JOIN game_labels l ON l.game = m.game WHERE m.day >= ? GROUP BY m.game ORDER BY minutes DESC LIMIT 40`).all(fromDay, fromDay);
      return {
        now: current(t),
        sightings: q("SELECT * FROM sightings ORDER BY id DESC LIMIT 100").all(),
        games,
        gameDays: q("SELECT day, SUM(minutes) minutes FROM game_minutes WHERE day >= ? GROUP BY day ORDER BY day").all(from),
        memberDays: q("SELECT day, COUNT(*) members FROM member_days WHERE day >= ? GROUP BY day ORDER BY day").all(from),
        step,
        series: [...buckets.values()],
        peak,
        peakToday: today ? { users: today.users, at: today.t } : null,
        sessions: rows.reduce((s, r) => s + r.sessions, 0),
        visitors: q("SELECT day, COUNT(*) AS visitors FROM visitors WHERE day >= ? GROUP BY day ORDER BY day").all(from),
      };
    },
    /** Calls fn({ type: "metrics", row }) every 10 s with the numbers now; returns an unsubscribe. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      timers.forEach(clearInterval);
      db.close();
    },
    _sample: sample, // tests
    _gauges: writeGauges,
  };
}
