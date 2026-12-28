import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import express from "express";
import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { musicLibrary } from "../src/server/accounts/music.mjs";
import { hlsParts, memo, mergeSongs, popular, seconds, soundcloudSong, youtubePage, youtubeSong } from "../src/server/music-sources.mjs";
import { appleDeveloperToken, artUrl, cleanOrigin, musicRouter, readState, signState } from "../src/server/music.mjs";

test("cleanOrigin keeps https origins and local http only", () => {
  assert.equal(cleanOrigin("https://phantom.lol/some/path?x=1"), "https://phantom.lol");
  assert.equal(cleanOrigin("https://a.example:8443"), "https://a.example:8443");
  assert.equal(cleanOrigin("http://localhost:9090"), "http://localhost:9090");
  assert.equal(cleanOrigin("http://evil.example"), null);
  assert.equal(cleanOrigin("javascript:alert(1)"), null);
  assert.equal(cleanOrigin(""), null);
});

test("state is signed, tamper-proof and expires", () => {
  const secret = "s3cret";
  const now = 1_000_000;
  const state = signState(secret, { r: "https://mirror.example" }, now);
  assert.equal(readState(secret, state, now + 1000).r, "https://mirror.example");
  assert.equal(readState("other", state, now + 1000), null);
  const [body, mac] = state.split(".");
  const forged = Buffer.from(JSON.stringify({ r: "https://evil.example", e: now + 99999 })).toString("base64url");
  assert.equal(readState(secret, `${forged}.${mac}`, now), null);
  assert.equal(readState(secret, `${body}.${mac}`, now + 11 * 60_000), null);
  assert.equal(readState(secret, "garbage", now), null);
});

test("Apple developer token is a valid ES256 JWT", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const token = appleDeveloperToken({ teamId: "TEAM123", keyId: "KEY456", privateKey, now: 1_700_000_000_000 });
  const [h, p, sig] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "ES256", kid: "KEY456" });
  const payload = JSON.parse(Buffer.from(p, "base64url"));
  assert.equal(payload.iss, "TEAM123");
  assert.equal(payload.exp - payload.iat, 7 * 86400);
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
});

/** GET with a chosen Host header (fetch won't send one). Resolves { status, location }. */
const getAs = (url, host) =>
  new Promise((resolve, reject) => {
    request(url, { headers: { Host: host } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, location: res.headers.location });
    })
      .on("error", reject)
      .end();
  });

async function serve(router) {
  const app = express().use("/v1/api/music", router);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}/v1/api/music`, close: () => server.close() };
}

test("config reports what's set up", async () => {
  const { base, close } = await serve(musicRouter({ env: { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "sec", YTDLP_PATH: "yt-dlp" }, invidious: true }));
  try {
    const c = await (await fetch(base + "/config")).json();
    assert.equal(c.spotify.clientId, "cid");
    assert.equal(c.apple, false);
    assert.equal(c.youtube, "direct");
    assert.equal(c.soundcloud, true);
  } finally {
    close();
  }
});

test("Spotify sign-in: mirrors bounce to the auth origin, only Shadow mirrors may receive tokens", async () => {
  const env = { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "sec", SHADOW_MUSIC_AUTH_ORIGIN: "https://auth.example" };
  let exchanged = null;
  const fetchImpl = async (url, init) => {
    assert.equal(url, "https://accounts.spotify.com/api/token");
    exchanged = Object.fromEntries(new URLSearchParams(init.body.toString()));
    return Response.json({ access_token: "AT", refresh_token: "RT", expires_in: 3600 });
  };
  const allowReturn = (o) => o === "https://mirror.example";
  const { base, close } = await serve(musicRouter({ env, allowReturn, fetchImpl }));
  try {
    // From a mirror host: redirected to the auth origin's own login route.
    let r = await getAs(`${base}/spotify/login?return=${encodeURIComponent("https://mirror.example")}`, "mirror.example");
    assert.equal(r.status, 302);
    assert.equal(r.location, "https://auth.example/v1/api/music/spotify/login?return=https%3A%2F%2Fmirror.example");

    // On the auth origin: off to Spotify with the registered redirect URI.
    r = await getAs(`${base}/spotify/login?return=${encodeURIComponent("https://mirror.example")}`, "auth.example");
    assert.equal(r.status, 302);
    const auth = new URL(r.location);
    assert.equal(auth.origin, "https://accounts.spotify.com");
    assert.equal(auth.searchParams.get("redirect_uri"), "https://auth.example/v1/api/music/spotify/callback");
    const state = auth.searchParams.get("state");

    // A site that isn't Shadow's is refused.
    r = await getAs(`${base}/spotify/login?return=${encodeURIComponent("https://evil.example")}`, "auth.example");
    assert.equal(r.status, 400);

    // Callback: tokens go to the mirror's done page, in the fragment.
    r = await getAs(`${base}/spotify/callback?code=C0DE&state=${encodeURIComponent(state)}`, "auth.example");
    assert.equal(r.status, 302);
    const done = new URL(r.location);
    assert.equal(done.origin + done.pathname, "https://mirror.example/v1/api/music/done");
    const frag = new URLSearchParams(done.hash.slice(1));
    const tokens = JSON.parse(Buffer.from(frag.get("t"), "base64url"));
    assert.equal(tokens.access_token, "AT");
    assert.equal(tokens.refresh_token, "RT");
    assert.equal(exchanged.code, "C0DE");
    assert.equal(exchanged.redirect_uri, "https://auth.example/v1/api/music/spotify/callback");

    // A forged state is rejected.
    r = await getAs(`${base}/spotify/callback?code=x&state=abc.def`, "auth.example");
    assert.equal(r.status, 400);
  } finally {
    close();
  }
});

test("Spotify refresh keeps the old refresh token when Spotify doesn't send a new one", async () => {
  const env = { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "sec" };
  const fetchImpl = async () => Response.json({ access_token: "AT2", expires_in: 3600 });
  const { base, close } = await serve(musicRouter({ env, fetchImpl }));
  try {
    const r = await fetch(base + "/spotify/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: "RT" }) });
    const data = await r.json();
    assert.equal(data.access_token, "AT2");
    assert.equal(data.refresh_token, "RT");
  } finally {
    close();
  }
});

const transcoding = (protocol, extra = {}) => ({ url: "https://api-v2.soundcloud.com/media/1/stream", format: { protocol, mime_type: 'audio/mp4; codecs="mp4a.40.2"' }, ...extra });
const scTrack = (id, transcodings, extra) => ({ id, title: "Song " + id, full_duration: 120_000, user: { username: "Someone" }, artwork_url: "https://i1.sndcdn.com/a-large.jpg", media: { transcodings }, ...extra });

test("SoundCloud: encrypted, preview-only and very long tracks aren't offered", () => {
  assert.equal(soundcloudSong(scTrack(1, [transcoding("hls")])).art, "https://i1.sndcdn.com/a-t500x500.jpg");
  assert.equal(soundcloudSong(scTrack(1, [transcoding("cbc-encrypted-hls"), transcoding("ctr-encrypted-hls")])), null);
  assert.equal(soundcloudSong(scTrack(1, [transcoding("hls", { snipped: true })])), null);
  assert.equal(soundcloudSong(scTrack(1, [transcoding("hls")], { full_duration: 3 * 3600_000 })), null);
});

test("SoundCloud: search, and a stream joined from its pieces that can be seeked", async () => {
  const id = "a".repeat(32);
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (url === "https://soundcloud.com/") return new Response('<script crossorigin src="https://a-v2.sndcdn.com/x.js"></script>');
    if (u.hostname === "music.youtube.com") return new Response("", { status: 500 });
    if (u.hostname === "a-v2.sndcdn.com") return new Response(`{client_id:"${id}"}`);
    if (u.hostname === "cdn.example") return new Response({ "/i.mp4": "AB", "/0.m4s": "CDE", "/1.m4s": "FG" }[u.pathname] ?? '#EXTM3U\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:10,\n0.m4s\n#EXTINF:5,\n1.m4s\n');
    assert.equal(u.searchParams.get("client_id"), id);
    if (u.pathname === "/search/tracks") return Response.json({ collection: [scTrack(7, [transcoding("hls")]), scTrack(8, [transcoding("ctr-encrypted-hls")])] });
    if (u.pathname === "/tracks/7") return Response.json(scTrack(7, [transcoding("hls")]));
    return Response.json({ url: "https://cdn.example/list.m3u8" });
  };
  const { base, close } = await serve(musicRouter({ env: {}, fetchImpl }));
  try {
    const { tracks } = await (await fetch(base + "/search?source=soundcloud&q=lofi")).json();
    assert.deepEqual(tracks.map((t) => [t.id, t.duration]), [["7", 120]]);
    assert.equal(await (await fetch(base + "/stream/soundcloud/7")).text(), "ABCDEFG");
    const part = await fetch(base + "/stream/soundcloud/7", { headers: { Range: "bytes=2-4" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 2-4/7");
    assert.equal(await part.text(), "CDE");
    assert.equal((await fetch(base + "/stream/soundcloud/7", { headers: { Range: "bytes=99-" } })).status, 416);
    assert.equal((await fetch(base + "/stream/youtube/--exec")).status, 404, "not a video id");
    // One source down doesn't take the rest of a search with it.
    const all = await (await fetch(base + "/search?q=lofi")).json();
    assert.deepEqual([all.songs.length, all.uploads.length], [0, 1]);
    assert.equal((await fetch(base + "/page/VLPLsomeone")).status, 404);
  } finally {
    close();
  }
});

test("A search drops the covers nobody plays, but not a small artist's songs", () => {
  const left = (counts, least) => popular(counts, (n) => n, least);
  assert.deepEqual(left([3.7e9, 1600, 4.2e9, 222e3, 366e3, 524], 4), [3.7e9, 4.2e9, 222e3, 366e3]);
  assert.deepEqual(left([900, 40, 12]), [900, 40, 12]);
  assert.deepEqual(left([5, 1e9]), [5, 1e9]);
  assert.deepEqual(left([]), []);
});

const run = (text, browseId, type) => ({ text, ...(browseId && { navigationEndpoint: { browseEndpoint: { browseId, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: "MUSIC_PAGE_TYPE_" + type } } } } }) });
const column = (...runs) => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs } } });

test("YouTube Music rows and pages become songs with their artist and album", () => {
  const row = { playlistItemData: { videoId: "v1" }, flexColumns: [column(run("Song")), column(run("One", "UCone12", "ARTIST"), run(" & "), run("Two", "UCtwo12", "ARTIST"), run(" • "), run("Record", "MPREb_rec", "ALBUM"), run(" • "), run("3:37"))] };
  const song = youtubeSong(row);
  assert.deepEqual([song.title, song.artist, song.artistId, song.album, song.albumId, song.duration], ["Song", "One & Two", "UCone12", "Record", "MPREb_rec", 217]);

  // An album's rows only have a title and a length; the header has the rest.
  // An artist page gives the album its own column; it must not end up in the artist's name.
  const columns = youtubeSong({ playlistItemData: { videoId: "v9" }, flexColumns: [column(run("Snooze")), column(run("SZA")), column(run("1B plays")), column(run("SOS", "MPREb_sos", "ALBUM"))] });
  assert.equal(columns.artist, "SZA");
  assert.equal(columns.album, "SOS");
  const page = youtubePage("MPREb_rec12", {
    a: { musicResponsiveHeaderRenderer: { title: { runs: [run("Record")] }, straplineTextOne: { runs: [run("One", "UCone12", "ARTIST")] } } },
    b: { musicShelfRenderer: { contents: [{ musicResponsiveListItemRenderer: { playlistItemData: { videoId: "v2" }, flexColumns: [column(run("Track")), column()], fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: { runs: [run("1:05")] } } }] } }] } },
  });
  assert.deepEqual(page.songs.map((t) => [t.title, t.artist, t.album, t.duration]), [["Track", "One", "Record", 65]]);
});

test("a merged search lists each song once, in Spotify's order, in the copy that plays anywhere", () => {
  const s = (provider, title, artist, extra) => ({ provider, title, artist, ...extra });
  const merged = mergeSongs(
    [s("spotify", "Hey Ya! (feat. X)", "Outkast", { uri: "u1" }), s("spotify", "Only Spotify", "A", { uri: "u2" })],
    [s("youtube", "Only YouTube", "B"), s("youtube", "Hey Ya!", "OutKast"), s("youtube", "Hey Ya", "Outkast")]);
  assert.deepEqual(merged.map((t) => [t.provider, t.title, t.uri]), [["youtube", "Hey Ya!", "u1"], ["spotify", "Only Spotify", "u2"], ["youtube", "Only YouTube", undefined]]);
});

test("small music helpers", async () => {
  assert.equal(seconds("1:02:03"), 3723);
  assert.deepEqual(hlsParts("#EXTM3U\r\nhttps://b/x.ts\r\n", "https://a/l.m3u8"), ["https://b/x.ts"]);
  assert.equal(artUrl("https://i1.sndcdn.com/a.jpg"), "https://i1.sndcdn.com/a.jpg");
  for (const bad of ["http://i.ytimg.com/a.jpg", "https://localhost/a", "https://i.ytimg.com.evil.example/a", "https://i.ytimg.com:8443/a", undefined]) assert.equal(artUrl(bad), null);
  let calls = 0;
  const once = memo(1000, 5, async () => { if (++calls === 1) throw new Error("first"); return calls; });
  await assert.rejects(once("a"));
  assert.deepEqual(await Promise.all([once("a"), once("a")]), [2, 2]);
});

test("playlists belong to one member; plays and likes feed suggestions", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1),(2)");
  const fail = (status, message) => { throw Object.assign(new Error(message), { publicStatus: status }); };
  const app = express().use((req, _res, next) => { req.uid = Number(req.headers["x-uid"]); next(); }, musicLibrary({ express, db, limit() {}, fail }),
    (err, _req, res, _next) => res.status(err.publicStatus || 500).json({ error: err.message }));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const ask = async (uid, path, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: body ? "POST" : "GET", headers: { "x-uid": uid, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const song = (id, extra) => ({ provider: "youtube", id, title: "T" + id, artist: "A" + id, duration: 10, art: "https://i.ytimg.com/x.jpg", ...extra });
  try {
    const { id } = await ask(1, "/playlists", { name: " Mix ", add: [song("a"), song("b"), song("a"), { provider: "nope", id: "x", title: "x" }] });
    assert.deepEqual((await ask(1, `/playlists/${id}`)).tracks.map((t) => t.id), ["a", "b"]);
    assert.equal((await ask(1, `/playlists/${id}`, { add: [song("b"), song("c", { art: "javascript:1", junk: 1 })] })).added, 1);
    const added = (await ask(1, `/playlists/${id}`)).tracks.at(-1);
    assert.equal(added.art, null);
    assert.equal(added.junk, undefined);
    await ask(1, `/playlists/${id}`, { remove: "youtube:a", name: "Renamed" });
    // Someone else's playlist can't be read, changed or deleted.
    for (const body of [undefined, { add: [song("z")] }, { delete: true }]) assert.equal((await ask(2, `/playlists/${id}`, body)).status, 404);

    await ask(1, "/playlists/liked", { add: [song("l")] });
    assert.equal((await ask(1, "/playlists/liked", { delete: true })).status, 400);
    let home = await ask(1, "/");
    assert.deepEqual(home.playlists.map((p) => [p.name, p.count]), [["Liked Songs", 1], ["Renamed", 2]]);
    assert.deepEqual(home.liked, ["youtube:l"]);
    assert.deepEqual(home.seeds.map((t) => t.id), ["l"], "likes, until something is played");
    for (const played of ["p", "q", "p"]) await ask(1, "/played", { song: song(played) });
    home = await ask(1, "/");
    assert.deepEqual(home.seeds.map((t) => t.id), ["p", "q"]);
    assert.deepEqual(home.artists.map((a) => a.name), ["Ap", "Aq"]);
    assert.deepEqual((await ask(2, "/")).recent, []);
    assert.deepEqual(await ask(1, `/playlists/${id}`, { delete: true }), { status: 200 });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM music_songs WHERE playlist=?").get(Number(id)).n, 0);
  } finally {
    server.close();
  }
});
