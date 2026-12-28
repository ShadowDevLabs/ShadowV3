// Where Shadow's music comes from: YouTube Music, SoundCloud, and Apple's public charts. No keys needed.
// The YouTube and SoundCloud approaches follow github.com/Rubiks-Head/MusicAPI (MIT). Its Spotify audio
// isn't here: that decrypts Spotify's DRM. Spotify songs play through Spotify's own player, or as the
// same song from one of these sources.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const HOUR = 3600_000;
const run = promisify(execFile);

/** Where scripts/ytdlp-install.mjs puts yt-dlp. */
export const YTDLP = fileURLToPath(new URL(`../../data/bin/yt-dlp${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));

/** "3:37" -> 217 */
export const seconds = (clock) => String(clock ?? "").split(":").reduce((total, part) => total * 60 + (Number(part) || 0), 0);

/** Every value stored under `key`, at any depth: YouTube nests the same renderers differently per page. */
function findAll(node, key, out = []) {
  if (node && typeof node === "object")
    for (const [k, value] of Object.entries(node)) k === key ? out.push(value) : findAll(value, key, out);
  return out;
}

/** Remembers answers for `ttl`, shares one in-flight request, and forgets failures. */
export function memo(ttl, max, load) {
  const entries = new Map();
  const get = (key) => {
    const hit = entries.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    entries.delete(key);
    if (entries.size >= max) entries.delete(entries.keys().next().value);
    const entry = { until: Date.now() + ttl, value: load(key) };
    entries.set(key, entry);
    entry.value.catch(() => entries.get(key) === entry && entries.delete(key));
    return entry.value;
  };
  get.forget = (key) => entries.delete(key);
  return get;
}

const textOf = (node) => (node?.runs ?? []).map((r) => r.text).join("");
const pageOf = (node) => {
  const to = node?.navigationEndpoint?.browseEndpoint ?? node?.browseEndpoint;
  return { id: to?.browseId, type: to?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType };
};
const runsTo = (runs, type) => runs.filter((r) => pageOf(r).type === type);
const ARTIST = "MUSIC_PAGE_TYPE_ARTIST", ALBUM = "MUSIC_PAGE_TYPE_ALBUM";
/** Pages offered here: artists, albums, and YouTube Music's own playlists (not ones people made). */
export const PAGE_ID = /^(UC|MPREb_|VLRDCLAK5uy_)[\w-]{5,60}$/;
// Google resizes these pictures by the end of their address.
const bigArt = (node, size = "w400-h400") => findAll(node, "thumbnails")[0]?.at(-1)?.url?.replace(/=w\d+-h\d+/, `=${size}`) ?? null;
const CLOCK = /^\d+(:\d\d)+$/;

/** A song from any of YouTube Music's rows. `about` is the byline: "Artist & Artist • Album • 3:37". */
function songOf(id, title, about, item, length) {
  if (!id || !title) return null;
  const parts = about.map((r) => r.text).join("").split(" • ");
  const album = runsTo(about, ALBUM)[0];
  return {
    provider: "youtube", id, title, artist: CLOCK.test(parts[0]) ? "" : parts[0], artistId: pageOf(runsTo(about, ARTIST)[0]).id,
    album: album?.text ?? "", albumId: pageOf(album).id, duration: seconds(length || parts.find((part) => CLOCK.test(part))), art: bigArt(item.thumbnail),
  };
}
export function youtubeSong(item) {
  const [title, byline, plays, album] = (item.flexColumns ?? []).map((col) => col.musicResponsiveListItemFlexColumnRenderer?.text);
  const song = songOf(item.playlistItemData?.videoId, textOf(title), [...(byline?.runs ?? []), ...(album?.runs ? [{ text: " • " }, ...album.runs] : [])], item,
    textOf(item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text));
  return song && { ...song, plays: countIn(textOf(plays)) };
}
/** "3.7B plays" as a number; 0 when there is none. */
const countIn = (text = "") => {
  const [, n, unit] = /^([\d.]+)([KMB]?) /.exec(text) ?? [];
  return n ? n * { "": 1, K: 1e3, M: 1e6, B: 1e9 }[unit] : 0;
};
/**
 * Leaves out what next to nobody plays compared with the best known result: covers and namesakes of a hit.
 * A search for something small keeps its results, and the first one and the `least` best known always stay.
 */
export function popular(list, countOf, least = 1) {
  const counts = list.map(countOf).sort((a, b) => b - a);
  const floor = Math.min(counts[0] / 10_000, counts[least - 1] ?? 0);
  return list.filter((item, i) => i === 0 || countOf(item) >= floor);
}
const youtubeRadioSong = (item) => songOf(item.videoId, textOf(item.title), item.longBylineText?.runs ?? [], item, textOf(item.lengthText));

/** An artist, album or playlist to open, from a picture card or a row. */
export function youtubeCard(item) {
  const { id, type } = pageOf(item);
  if (!PAGE_ID.test(id ?? "")) return null;
  const [title, note] = item.flexColumns ? item.flexColumns.map((col) => textOf(col.musicResponsiveListItemFlexColumnRenderer?.text)) : [textOf(item.title), textOf(item.subtitle)];
  return { kind: type === ARTIST ? "artist" : type === ALBUM ? "album" : "playlist", id, title, note: note?.replace(/^Artist • /, "") ?? "", art: bigArt(item.thumbnailRenderer ?? item.thumbnail) };
}
const cardsIn = (node) => ["musicTwoRowItemRenderer", "musicResponsiveListItemRenderer"].flatMap((key) => findAll(node, key)).map(youtubeCard).filter(Boolean);
const shelvesIn = (node) => findAll(node, "musicCarouselShelfRenderer")
  .map((shelf) => ({ title: textOf(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title), items: cardsIn(shelf.contents) }))
  .filter((shelf) => shelf.title && shelf.items.length > 1);

/** An artist's, album's or playlist's page: its songs, and shelves of cards. */
export function youtubePage(id, data) {
  const kind = id.startsWith("UC") ? "artist" : id.startsWith("MPREb_") ? "album" : "playlist";
  const head = data.header?.musicImmersiveHeaderRenderer ?? data.header?.musicVisualHeaderRenderer ?? findAll(data, "musicResponsiveHeaderRenderer")[0] ?? {};
  const by = head.straplineTextOne, artist = kind === "album" ? textOf(by) : "";
  const page = {
    kind, id, title: textOf(head.title), artist, artistId: pageOf(by?.runs?.[0]).id, art: bigArt(head.thumbnail),
    note: [textOf(head.subtitle), textOf(head.monthlyListenerCount), textOf(head.secondSubtitle)].filter(Boolean).join(" • "),
    banner: kind === "artist" ? bigArt(head.thumbnail, "w1600-h667") : null,
  };
  const rows = findAll(data, kind === "playlist" ? "musicPlaylistShelfRenderer" : "musicShelfRenderer").flatMap((shelf) => findAll(shelf.contents, "musicResponsiveListItemRenderer"));
  // An album's rows leave out what its header says.
  page.songs = rows.map(youtubeSong).filter(Boolean).map((song) => (kind === "album"
    ? { ...song, artist: song.artist || artist, artistId: song.artistId || page.artistId, album: page.title, albumId: id, art: page.art } : song));
  page.shelves = shelvesIn(data);
  return page;
}

const plain = (text) => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[([](feat|ft|with)[^)\]]*[)\]]/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
/** One list from Spotify's and YouTube's results: Spotify's order first, each song once, in the copy that plays anywhere. */
export function mergeSongs(spotify, youtube) {
  const key = (song) => `${plain(song.title)}|${plain(song.artist.split(/, | & /)[0])}`;
  const rest = new Map();
  for (const song of youtube) if (!rest.has(key(song))) rest.set(key(song), song);
  const out = new Map();
  for (const song of spotify) {
    const same = rest.get(key(song));
    // `uri` lets someone with Spotify connected play it there.
    if (!out.has(key(song))) out.set(key(song), same ? { ...same, uri: song.uri } : song);
  }
  return [...new Map([...out, ...[...rest].filter(([k]) => !out.has(k))]).values()];
}

// SoundCloud's label catalogue is DRM-encrypted; only plain, full-length streams are offered.
const MAX_SOUNDCLOUD = 30 * 60; // shortcut: a track is joined in memory, stream it in pieces to allow long mixes
const plainStream = (track) => {
  const usable = (track.media?.transcodings ?? []).filter((t) => !t.snipped && !t.url.includes("/preview/"));
  return usable.find((t) => t.format.protocol === "progressive") ?? usable.find((t) => t.format.protocol === "hls");
};
export function soundcloudSong(track) {
  const duration = (track.full_duration || track.duration || 0) / 1000;
  if (!track.id || !plainStream(track) || duration > MAX_SOUNDCLOUD) return null;
  return {
    provider: "soundcloud", id: String(track.id), title: track.title, artist: track.user?.username ?? "", album: "",
    duration, art: (track.artwork_url || track.user?.avatar_url)?.replace("-large", "-t500x500") ?? null,
  };
}

/** The addresses in an HLS playlist, its init segment first. */
export function hlsParts(playlist, base) {
  const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)?.[1];
  const parts = playlist.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  return [...(init ? [init] : []), ...parts].map((part) => new URL(part, base).href);
}

/**
 * @param {{ fetchImpl?: typeof fetch, ytdlp?: string | null }} [opts] `ytdlp`: its path, null for none
 */
export function musicSources({ fetchImpl = fetch, ytdlp = null } = {}) {
  const get = async (url, init = {}) => {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(15_000), ...init, headers: { "User-Agent": UA, ...init.headers } });
    if (!r.ok) throw Object.assign(new Error(`${new URL(url).hostname} answered ${r.status}`), { status: r.status });
    return r;
  };

  // ---- YouTube Music ------------------------------------------------------------------------------
  const innertube = async (endpoint, body) =>
    (await get(`https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://music.youtube.com" },
      body: JSON.stringify({ context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20261201.01.00", hl: "en", gl: "US" } }, ...body }),
    })).json();
  // YouTube Music's own filters: only songs, artists or albums.
  const ONLY = { songs: "EgWKAQIIAWoKEAkQBRAKEAMQBA==", artists: "EgWKAQIgAWoKEAkQBRAKEAMQBA==", albums: "EgWKAQIYAWoKEAkQBRAKEAMQBA==" };
  const find = (query, only) => innertube("search", { query, params: ONLY[only] });

  let running = 0;
  const youtubeUrl = memo(4 * HOUR, 2000, async (id) => {
    if (running >= 6) throw Object.assign(new Error("Too many songs are starting. Try again."), { status: 503 });
    running++;
    try {
      const { stdout } = await run(ytdlp, ["--no-playlist", "--no-warnings", "--js-runtimes", `node:${process.execPath}`,
        "-f", "bestaudio[ext=m4a]/bestaudio", "--print", "%(available_at|0)s %(url)s", "--", `https://www.youtube.com/watch?v=${id}`], { timeout: 40_000, windowsHide: true });
      const [, from, url] = /^(\d+)\S* (https:\/\/\S+)/m.exec(stdout) ?? [];
      if (!url) throw new Error("yt-dlp gave no address");
      // YouTube answers 403 until its pre-roll's wait is over.
      await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, Math.max(0, from * 1000 - Date.now()))));
      return url;
    } finally {
      running--;
    }
  });

  // ---- SoundCloud ---------------------------------------------------------------------------------
  // The public id soundcloud.com's own page uses.
  const clientId = memo(24 * HOUR, 1, async () => {
    const page = await (await get("https://soundcloud.com/")).text();
    for (const [, src] of [...page.matchAll(/<script crossorigin src="([^"]+)"/g)].reverse()) {
      const id = /client_id[:=]\s*["']([0-9a-zA-Z]{32})["']/.exec(await (await get(new URL(src, "https://soundcloud.com/").href)).text())?.[1];
      if (id) return id;
    }
    throw new Error("SoundCloud's client id wasn't found");
  });
  const soundcloud = async (url, params = {}, retry = true) => {
    try {
      return await (await get(`${url}?${new URLSearchParams({ ...params, client_id: await clientId("") })}`)).json();
    } catch (e) {
      if (!retry || (e.status !== 401 && e.status !== 403)) throw e;
      clientId.forget(""); // it was replaced
      return soundcloud(url, params, false);
    }
  };
  const SC = "https://api-v2.soundcloud.com";
  // One file from the playlist's pieces, so the browser can play and seek it without an HLS player.
  const soundcloudAudio = memo(HOUR, 12, async (id) => {
    const track = await soundcloud(`${SC}/tracks/${id}`);
    const stream = soundcloudSong(track) && plainStream(track);
    if (!stream) throw Object.assign(new Error("SoundCloud doesn't stream this song openly"), { status: 404 });
    const { url } = await soundcloud(stream.url, track.track_authorization ? { track_authorization: track.track_authorization } : {});
    const type = stream.format.mime_type.split(";")[0];
    if (stream.format.protocol === "progressive") return { type, data: Buffer.from(await (await get(url)).arrayBuffer()) };
    const parts = hlsParts(await (await get(url)).text(), url);
    const data = [];
    for (let i = 0; i < parts.length; i += 8)
      data.push(...(await Promise.all(parts.slice(i, i + 8).map(async (part) => Buffer.from(await (await get(part)).arrayBuffer())))));
    return { type, data: Buffer.concat(data) };
  });

  const songs = (list, shape) => list.map(shape).filter(Boolean);
  const search = {
    youtube: async (q) => songs(findAll(await find(q, "songs"), "musicResponsiveListItemRenderer"), youtubeSong),
    soundcloud: async (q) => songs((await soundcloud(`${SC}/search/tracks`, { q, limit: 40 })).collection, soundcloudSong),
  };
  const artists = memo(HOUR, 500, async (q) => popular(cardsIn(await find(q, "artists")), (a) => countIn(a.note)).slice(0, 10));
  const albums = memo(HOUR, 500, async (q) => cardsIn(await find(q, "albums")).slice(0, 14));
  const page = memo(HOUR, 500, async (id) => youtubePage(id, await innertube("browse", { browseId: id })));
  /** What everyone sees on the home page: top artists and albums, and YouTube Music's playlists. */
  const discover = memo(HOUR, 1, async () => {
    const [home, charts] = await Promise.all(["FEmusic_home", "FEmusic_charts"].map((browseId) =>
      innertube("browse", { browseId }).catch(() => ({}))));
    const shelves = [
      ...shelvesIn(charts).filter((shelf) => shelf.items[0].kind === "artist").slice(0, 1).map((shelf) => ({ ...shelf, title: "Popular artists" })),
      ...shelvesIn(charts).filter((shelf) => shelf.items[0].kind === "album"),
      ...shelvesIn(home),
    ].filter((shelf) => shelf.items.length);
    if (!shelves.length) throw new Error("YouTube Music's home page came back empty");
    return shelves.map((shelf) => ({ ...shelf, items: shelf.items.slice(0, 20) }));
  });
  const related = {
    youtube: async (id) => songs(findAll(await innertube("next", { videoId: id, playlistId: `RDAMVM${id}`, isAudioOnly: true }), "playlistPanelVideoRenderer"), youtubeRadioSong).filter((t) => t.id !== id),
    soundcloud: async (id) => songs((await soundcloud(`${SC}/tracks/${id}/related`, { limit: 40 })).collection, soundcloudSong),
  };

  // ---- charts (names and pictures only; played as the same song from a source above) -----------------
  const top = memo(HOUR, 40, async (genre) => {
    if (!genre) {
      const { feed } = await (await get("https://rss.marketingtools.apple.com/api/v2/us/music/most-played/50/songs.json")).json();
      return feed.results.map((s) => ({ provider: "top", id: s.id, title: s.name, artist: s.artistName, album: "", duration: 0, art: s.artworkUrl100?.replace("100x100", "400x400") ?? null }));
    }
    const { feed } = await (await get(`https://itunes.apple.com/us/rss/topsongs/limit=50/genre=${genre}/json`)).json();
    return [feed.entry ?? []].flat().map((s) => ({
      provider: "top", id: s.id.attributes["im:id"], title: s["im:name"].label, artist: s["im:artist"].label, album: s["im:collection"]?.["im:name"]?.label ?? "",
      duration: 0, art: s["im:image"].at(-1).label.replace(/170x170/, "400x400"),
    }));
  });

  const bySource = (table) => {
    const load = memo(HOUR, 1000, (key) => table[key.slice(0, key.indexOf(":"))](key.slice(key.indexOf(":") + 1)));
    return (source, value) => load(`${source}:${value}`);
  };
  return { search: bySource(search), related: bySource(related), artists, albums, page, discover, top, youtubeUrl, soundcloudAudio, get };
}

export const findYtdlp = (env) => env.YTDLP_PATH || (existsSync(YTDLP) ? YTDLP : null);
