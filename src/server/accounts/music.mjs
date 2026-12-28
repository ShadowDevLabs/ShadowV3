// A member's music on shadow://music: playlists, Liked Songs, and what they play (for suggestions).
// Songs are kept as the small records the player uses. Mounted behind the member check, which sets req.uid.
const PROVIDERS = new Set(["youtube", "soundcloud", "spotify", "apple", "top"]);
const MAX_PLAYLISTS = 200;
const MAX_SONGS = 2000;
const MAX_HISTORY = 500;

const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
export const songKey = (song) => `${song.provider}:${song.id}`;

/** Only the fields a song has, or null when it isn't one. */
export function cleanSong(song) {
  if (!song || !PROVIDERS.has(song.provider) || !/^[\w.:-]{1,100}$/.test(song.id ?? "")) return null;
  const title = text(song.title, 300);
  if (!title) return null;
  const out = { provider: song.provider, id: String(song.id), title, artist: text(song.artist, 300), album: text(song.album, 300) };
  out.duration = Math.min(Math.max(0, Number(song.duration) || 0), 86_400);
  out.art = typeof song.art === "string" && /^https:\/\/\S{1,800}$/.test(song.art) ? song.art : null;
  for (const field of ["uri", "playId", "artistId", "albumId"]) if (/^[\w.:-]{1,120}$/.test(song[field] ?? "")) out[field] = String(song[field]);
  return out;
}

export function musicLibrary({ express, db, limit, fail }) {
  db.exec(`CREATE TABLE IF NOT EXISTS music_playlists(id INTEGER PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, liked INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS music_playlists_uid ON music_playlists(uid);
    CREATE UNIQUE INDEX IF NOT EXISTS music_playlists_liked ON music_playlists(uid) WHERE liked=1;
    CREATE TABLE IF NOT EXISTS music_songs(position INTEGER PRIMARY KEY AUTOINCREMENT, playlist INTEGER NOT NULL REFERENCES music_playlists(id) ON DELETE CASCADE,
      key TEXT NOT NULL, song TEXT NOT NULL, UNIQUE(playlist, key));
    CREATE TABLE IF NOT EXISTS music_plays(uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, song TEXT NOT NULL,
      plays INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(uid, key));`);
  const sql = (s) => db.prepare(s);
  const songs = (rows) => rows.map((row) => JSON.parse(row.song));

  /** A playlist of this member's by id; "liked" is Liked Songs, made on first use. */
  function own(uid, id) {
    if (id === "liked") {
      sql("INSERT OR IGNORE INTO music_playlists(uid,name,liked,updated) VALUES(?,'Liked Songs',1,?)").run(uid, Date.now());
      return sql("SELECT * FROM music_playlists WHERE uid=? AND liked=1").get(uid);
    }
    return sql("SELECT * FROM music_playlists WHERE uid=? AND id=?").get(uid, Number(id) || 0) ?? fail(404, "That playlist is gone.");
  }
  function add(playlist, list) {
    const insert = sql(`INSERT OR IGNORE INTO music_songs(playlist,key,song)
      SELECT ?,?,? WHERE (SELECT COUNT(*) FROM music_songs WHERE playlist=?) < ${MAX_SONGS}`);
    let added = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const song of list) added += Number(insert.run(playlist, songKey(song), JSON.stringify(song), playlist).changes);
      sql("UPDATE music_playlists SET updated=? WHERE id=?").run(Date.now(), playlist);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return added;
  }
  const songList = (value) => (Array.isArray(value) ? value.slice(0, MAX_SONGS).map(cleanSong).filter(Boolean) : []);
  const playlistName = (value) => text(value, 80) || fail(400, "Give the playlist a name.");

  const router = express.Router();
  router.use(express.json({ limit: "2mb" }), (req, _res, next) => {
    if (req.method !== "GET") limit("music:" + req.uid, 1200);
    next();
  });

  /** Everything the page starts with. `seeds` are the songs suggestions grow from. */
  router.get("/", (req, res) => {
    const { uid } = req;
    const liked = own(uid, "liked").id;
    const playlists = sql(`SELECT id, name, liked, (SELECT COUNT(*) FROM music_songs WHERE playlist=p.id) count,
      (SELECT json_extract(song,'$.art') FROM music_songs WHERE playlist=p.id AND json_extract(song,'$.art') IS NOT NULL ORDER BY position LIMIT 1) art
      FROM music_playlists p WHERE uid=? ORDER BY liked DESC, updated DESC, id DESC`).all(uid).map((p) => ({ ...p, id: p.liked ? "liked" : String(p.id), liked: !!p.liked }));
    // Often played counts for more, and fades over about two weeks.
    const seeds = songs(sql("SELECT song FROM music_plays WHERE uid=? ORDER BY plays / (1 + (? - last) / 1209600000.0) DESC, last DESC LIMIT 6").all(uid, Date.now()));
    res.json({
      playlists,
      liked: sql("SELECT key FROM music_songs WHERE playlist=?").all(liked).map((r) => r.key),
      recent: songs(sql("SELECT song FROM music_plays WHERE uid=? ORDER BY last DESC LIMIT 20").all(uid)),
      seeds: seeds.length ? seeds : songs(sql("SELECT song FROM music_songs WHERE playlist=? ORDER BY position DESC LIMIT 6").all(liked)),
      artists: sql(`SELECT json_extract(song,'$.artist') name, MAX(json_extract(song,'$.artistId')) id, MAX(json_extract(song,'$.art')) art FROM music_plays WHERE uid=? AND json_extract(song,'$.artist')<>''
        GROUP BY name ORDER BY SUM(plays) DESC, MAX(last) DESC LIMIT 12`).all(uid).map((r) => ({ ...r })),
    });
  });
  router.post("/playlists", (req, res) => {
    const name = playlistName(req.body?.name);
    if (sql("SELECT COUNT(*) n FROM music_playlists WHERE uid=?").get(req.uid).n > MAX_PLAYLISTS) fail(400, `You can have up to ${MAX_PLAYLISTS} playlists.`);
    const { id } = sql("INSERT INTO music_playlists(uid,name,updated) VALUES(?,?,?) RETURNING id").get(req.uid, name, Date.now());
    add(id, songList(req.body.add));
    res.json({ id: String(id), name });
  });
  router.get("/playlists/:id", (req, res) => {
    const list = own(req.uid, req.params.id);
    // Liked Songs shows the newest first; a playlist keeps the order it was made in.
    res.json({ name: list.name, liked: !!list.liked, tracks: songs(sql(`SELECT song FROM music_songs WHERE playlist=? ORDER BY position ${list.liked ? "DESC" : "ASC"}`).all(list.id)) });
  });
  /** {name} renames, {add: [songs]} adds, {remove: key} takes one out, {delete: true} deletes the playlist. */
  router.post("/playlists/:id", (req, res) => {
    const list = own(req.uid, req.params.id);
    const change = req.body ?? {};
    if (list.liked && (change.delete || change.name !== undefined)) fail(400, "Liked Songs can't be renamed or deleted.");
    if (change.delete === true) {
      sql("DELETE FROM music_playlists WHERE id=?").run(list.id);
      return res.json({});
    }
    if (change.name !== undefined) sql("UPDATE music_playlists SET name=? WHERE id=?").run(playlistName(change.name), list.id);
    if (typeof change.remove === "string") sql("DELETE FROM music_songs WHERE playlist=? AND key=?").run(list.id, change.remove);
    res.json({ added: change.add ? add(list.id, songList(change.add)) : 0 });
  });
  router.post("/played", (req, res) => {
    const song = cleanSong(req.body?.song) ?? fail(400, "Invalid song.");
    sql(`INSERT INTO music_plays(uid,key,song,plays,last) VALUES(?,?,?,1,?)
      ON CONFLICT(uid,key) DO UPDATE SET plays=plays+1, last=excluded.last, song=excluded.song`).run(req.uid, songKey(song), JSON.stringify(song), Date.now());
    sql(`DELETE FROM music_plays WHERE uid=? AND key NOT IN (SELECT key FROM music_plays WHERE uid=? ORDER BY last DESC LIMIT ${MAX_HISTORY})`).run(req.uid, req.uid);
    res.json({});
  });
  return router;
}
