// Music: one player that lives in the shell, so it keeps playing while you switch tabs.
//
// Sources
//   spotify  your Spotify library (Web Playback SDK; needs Premium to play in the browser)
//   apple    your Apple Music library (MusicKit on the web; non-subscribers get previews)
//   youtube     free: YouTube Music songs, streamed by Shadow (src/server/music-sources.mjs)
//   soundcloud  free: SoundCloud songs, the same way
//   top         a chart entry: only a name and picture
// A chart entry, or a Spotify or Apple track that can't play in the browser (not signed in, no Premium,
// SDK blocked, DRM missing), is matched to the same song on a free source and played from there.
//
// The queue is ours, one track at a time on whichever backend fits it, so a queue can mix sources.
// shadow://music (public/music.html) is the full UI; the toolbar button has a mini player.
import { toast, showPopover, popoverOpenFor, hidePopover, h } from "/assets/js/ui.js";
import { cipherText } from "/assets/js/cipher-text.js";
import { reportSong } from "/assets/js/shadow-account.js";

const API = "/v1/api/music";
const STORE_KEY = "shadow-music";
const AUTH_KEY = "shadow-music-auth";
const SPOTIFY_API = "https://api.spotify.com/v1";
const SPOTIFY_SDK = "https://sdk.scdn.co/spotify-player.js";
const MUSICKIT = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
const FREE_SOURCES = ["youtube", "soundcloud"];

export const SOURCE_NAMES = { spotify: "Spotify", apple: "Apple Music", youtube: "YouTube", soundcloud: "SoundCloud", top: "Top songs" };
/** The same song is the same key everywhere, including on the server (accounts/music.mjs). */
export const songKey = (t) => `${t.provider}:${t.id}`;
/** Song pictures load through Shadow, whatever host they are on. */
export const artSrc = (url) => (url?.startsWith("https://") ? `${API}/art?u=${encodeURIComponent(url)}` : url || "");
/** Puts a .music-range slider at `value`, with the part before it filled in. */
export function setRange(el, value, max = 1) {
  el.max = max;
  el.value = value;
  el.style.setProperty("--fill", `${max ? Math.min(100, (value / max) * 100) : 0}%`);
}
export function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const loadScript = (src) =>
  new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Couldn't load ${new URL(src).hostname} (blocked on this network?)`));
    document.head.append(s);
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

class MusicError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// ---- track shapes ---------------------------------------------------------------------------------
const spTrack = (t) =>
  t && t.type !== "episode" && t.uri && !t.is_local
    ? {
        provider: "spotify",
        id: t.id,
        uri: t.uri,
        title: t.name,
        artist: (t.artists ?? []).map((a) => a.name).join(", "),
        album: t.album?.name ?? "",
        duration: (t.duration_ms ?? 0) / 1000,
        art: t.album?.images?.at(-2)?.url ?? t.album?.images?.[0]?.url ?? null,
      }
    : null;
const appleArt = (art, size = 300) => (art?.url ? art.url.replace("{w}", size).replace("{h}", size) : null);
const apTrack = (s) => {
  const a = s?.attributes;
  if (!a) return null;
  return {
    provider: "apple",
    id: s.id,
    playId: a.playParams?.catalogId || a.playParams?.id || s.id,
    title: a.name,
    artist: a.artistName ?? "",
    album: a.albumName ?? "",
    duration: (a.durationInMillis ?? 0) / 1000,
    art: appleArt(a.artwork),
  };
};
export class Music extends EventTarget {
  constructor(tabs) {
    super();
    this.tabs = tabs;
    this.state = this.load();
    this.queue = [];
    this.index = -1;
    this.playing = false;
    this.loading = false;
    this.position = 0;
    this.duration = 0;
    this.error = null;
    this.backend = null; // "audio" | "spotify" | "apple"
    this.matchCache = new Map();
    this.listeners = new Set();
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.audio.volume = this.state.volume;
    this.bindAudio();
    this.button = document.getElementById("music-button");
    this.button?.addEventListener("click", () => this.togglePanel());
    this.ticker = null;
    // Sign-ins finish on a page of this same origin (/v1/api/music/done): it tells us here.
    try {
      this.channel = new BroadcastChannel("shadow-music");
      this.channel.onmessage = (e) => this.authMessage(e.data);
    } catch {}
    addEventListener("storage", (e) => {
      if (e.key === AUTH_KEY && e.newValue) {
        try {
          this.authMessage(JSON.parse(e.newValue));
        } catch {}
      }
    });
    addEventListener("message", (e) => e.origin === location.origin && e.data?.type === "shadow-music-auth" && this.authMessage(e.data));
    this.setupMediaSession();
  }

  // ---- saved state --------------------------------------------------------------------------------
  load() {
    let s = {};
    try {
      s = JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {};
    } catch {}
    return {
      account: s.account ?? null, // "spotify" | "apple" | null: whose library the page shows
      spotify: s.spotify ?? null, // { access_token, refresh_token, expires_at }
      apple: !!s.apple,
      shuffle: !!s.shuffle,
      matchFree: !!s.matchFree, // always play account tracks through a free source
      volume: typeof s.volume === "number" ? Math.min(1, Math.max(0, s.volume)) : 0.8,
    };
  }
  save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(this.state));
    } catch {}
  }

  config() {
    this._config ??= fetch(`${API}/config`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}))
      .then(async (c) => {
        // Without yt-dlp on the server, YouTube only while Shadow's Invidious can actually play things.
        if (c.youtube === "invidious") {
          const ok = await fetch("/v1/api/invidious/health", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : {}))
            .then((d) => d.ok === true)
            .catch(() => false);
          if (!ok) c.youtube = null;
        }
        return { spotify: c.spotify ?? null, apple: !!c.apple, youtube: c.youtube ?? null, soundcloud: !!c.soundcloud };
      });
    return this._config;
  }

  /** Free sources this server offers, best first. */
  async freeSources() {
    const c = await this.config();
    return FREE_SOURCES.filter((s) => c[s]);
  }
  setMatchFree(on) {
    this.state.matchFree = !!on;
    this.save();
    this.changed();
  }

  // ---- change notifications -----------------------------------------------------------------------
  /** callback(snapshot); returns an unsubscribe function. Pages must unsubscribe when they unload. */
  subscribe(callback) {
    this.listeners.add(callback);
    try {
      callback(this.snapshot());
    } catch {}
    return () => this.listeners.delete(callback);
  }
  changed() {
    const snap = this.snapshot();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch {
        this.listeners.delete(cb); // a page that went away without unsubscribing
      }
    }
    this.renderButton();
    // Not while a slider in it is held: redrawing would drop it.
    if (popoverOpenFor(this.button) && !document.querySelector(".music-mini input:active")) this.renderPanel();
    this.updateMediaSession();
  }
  snapshot() {
    return {
      track: this.queue[this.index] ?? null,
      queue: this.queue,
      index: this.index,
      playing: this.playing,
      loading: this.loading,
      position: this.position,
      duration: this.duration || this.queue[this.index]?.duration || 0,
      volume: this.state.volume,
      account: this.state.account,
      connected: { spotify: !!this.state.spotify, apple: this.state.apple },
      matchFree: this.state.matchFree,
      shuffle: this.state.shuffle,
      repeat: this.repeat ?? "off",
      backend: this.backend,
      error: this.error,
    };
  }

  // ---- accounts -----------------------------------------------------------------------------------
  async connect(provider) {
    if (provider === "spotify") return this.connectSpotify();
    if (provider === "apple") return this.connectApple();
  }

  connectSpotify() {
    const url = `${API}/spotify/login?return=${encodeURIComponent(location.origin)}`;
    const popup = window.open(url, "shadow-music-signin", "width=480,height=720");
    if (!popup) throw new MusicError("Your browser blocked the sign-in pop-up. Allow pop-ups for this site and try again.", "popup");
    return new Promise((resolve, reject) => {
      this.pendingAuth = { resolve, reject };
      // The pop-up may lose its link to us (COOP), so a closed pop-up isn't a sure "cancelled": wait a bit after.
      const poll = setInterval(() => {
        let closed = false;
        try {
          closed = popup.closed;
        } catch {}
        if (closed) {
          clearInterval(poll);
          setTimeout(() => {
            if (this.pendingAuth?.resolve === resolve) {
              this.pendingAuth = null;
              reject(new MusicError("Sign-in was cancelled.", "cancelled"));
            }
          }, 1500);
        }
      }, 700);
    });
  }

  authMessage(msg) {
    if (!msg || msg.type !== "shadow-music-auth" || msg.at === this.lastAuthAt) return;
    this.lastAuthAt = msg.at;
    try {
      localStorage.removeItem(AUTH_KEY);
    } catch {}
    const pending = this.pendingAuth;
    this.pendingAuth = null;
    if (msg.error || !msg.tokens?.access_token) {
      const text = msg.error === "access_denied" ? "Sign-in was cancelled." : `Spotify sign-in failed (${msg.error || "no token"}).`;
      pending ? pending.reject(new MusicError(text, msg.error)) : toast(text);
      return;
    }
    this.state.spotify = msg.tokens;
    this.state.account = "spotify";
    this.save();
    this.changed();
    pending?.resolve();
  }

  async connectApple() {
    const mk = await this.musicKit();
    await mk.authorize();
    if (!mk.isAuthorized) throw new MusicError("Apple Music sign-in was cancelled.", "cancelled");
    this.state.apple = true;
    this.state.account = "apple";
    this.save();
    this.changed();
  }

  async disconnect(provider) {
    if (this.queue[this.index]?.provider === provider) this.stop();
    if (provider === "spotify") {
      this.state.spotify = null;
      this.spPlayer?.disconnect();
      this.spPlayer = null;
      this.spReady = null;
    } else if (provider === "apple") {
      this.state.apple = false;
      try {
        await this.mk?.unauthorize();
      } catch {}
    }
    if (this.state.account === provider) this.state.account = this.state.spotify ? "spotify" : this.state.apple ? "apple" : null;
    this.save();
    this.changed();
  }

  setAccount(provider) {
    this.state.account = provider;
    this.save();
    this.changed();
  }

  // ---- Spotify ------------------------------------------------------------------------------------
  async spotifyToken() {
    const t = this.state.spotify;
    if (!t) throw new MusicError("Not signed in to Spotify.", "signed_out");
    if (t.expires_at - 60_000 > Date.now()) return t.access_token;
    this._refreshing ??= fetch(`${API}/spotify/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: t.refresh_token }),
    })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (r.status === 401) {
          this.state.spotify = null;
          if (this.state.account === "spotify") this.state.account = this.state.apple ? "apple" : null;
          this.save();
          this.changed();
          throw new MusicError("Your Spotify sign-in expired. Connect again.", "signed_out");
        }
        if (!r.ok) throw new MusicError("Couldn't reach Spotify. Try again in a moment.", "refresh");
        this.state.spotify = data;
        this.save();
        return data.access_token;
      })
      .finally(() => (this._refreshing = null));
    return this._refreshing;
  }

  async spotify(path, { method = "GET", body, retry = true } = {}) {
    const token = await this.spotifyToken();
    const url = path.startsWith("https://") ? path : SPOTIFY_API + path;
    const r = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => {
      throw new MusicError("Couldn't reach Spotify (blocked on this network?).", "network");
    });
    if (r.status === 401 && retry) {
      this.state.spotify.expires_at = 0;
      return this.spotify(path, { method, body, retry: false });
    }
    if (r.status === 429 && retry) {
      await sleep(Math.min(10, Number(r.headers.get("retry-after")) || 2) * 1000);
      return this.spotify(path, { method, body, retry: false });
    }
    if (r.status === 403) {
      const data = await r.json().catch(() => ({}));
      const msg = String(data.error?.message ?? "");
      if (/premium/i.test(msg)) throw new MusicError("Playing Spotify in the browser needs Spotify Premium.", "premium");
      throw new MusicError("Spotify refused this account. While Shadow's Spotify app is in development mode, only accounts on its allowlist can use it.", "forbidden");
    }
    if (r.status === 204 || r.status === 202) return null;
    if (!r.ok) throw new MusicError(`Spotify error ${r.status}.`, "http");
    return r.json().catch(() => null);
  }

  async spotifyPages(path, pick, max = 500) {
    const out = [];
    let next = path;
    while (next && out.length < max) {
      const page = await this.spotify(next);
      for (const item of page?.items ?? []) {
        const t = pick(item);
        if (t) out.push(t);
      }
      next = page?.next ?? null;
    }
    return out;
  }

  /** The Web Playback SDK device, once. Resolves to the device id or throws (no Premium, blocked, no DRM). */
  spotifyDevice() {
    this.spReady ??= (async () => {
      if (!window.Spotify) {
        const ready = new Promise((resolve) => (window.onSpotifyWebPlaybackSDKReady = resolve));
        await loadScript(SPOTIFY_SDK);
        await Promise.race([ready, sleep(15000).then(() => Promise.reject(new MusicError("Spotify's player didn't start.", "sdk")))]);
      }
      const player = new window.Spotify.Player({
        name: "Shadow",
        getOAuthToken: (cb) => this.spotifyToken().then(cb, () => cb("")),
        volume: this.state.volume,
      });
      this.spPlayer = player;
      const device = await new Promise((resolve, reject) => {
        const fail = (code, text) => () => reject(new MusicError(text, code));
        player.addListener("ready", ({ device_id }) => resolve(device_id));
        player.addListener("account_error", fail("premium", "Playing Spotify in the browser needs Spotify Premium."));
        player.addListener("initialization_error", fail("drm", "This browser can't play Spotify (no DRM support here)."));
        player.addListener("authentication_error", fail("auth", "Spotify didn't accept the sign-in. Connect again."));
        player.connect().then((ok) => ok || reject(new MusicError("Spotify's player didn't connect.", "sdk")));
        setTimeout(() => reject(new MusicError("Spotify's player didn't start.", "sdk")), 20000);
      });
      player.addListener("player_state_changed", (s) => this.spotifyState(s));
      player.addListener("playback_error", ({ message }) => this.backendFailed(new MusicError(message || "Spotify couldn't play this.", "playback")));
      return device;
    })().catch((e) => {
      this.spReady = null;
      this.spPlayer?.disconnect();
      this.spPlayer = null;
      throw e;
    });
    return this.spReady;
  }

  spotifyState(s) {
    if (this.backend !== "spotify" || !s) return;
    const cur = this.queue[this.index];
    const now = s.track_window?.current_track;
    const sameTrack = now && cur && (now.id === cur.id || now.uri === cur.uri || now.linked_from?.uri === cur.uri);
    // One track at a time: when it's over Spotify parks at 0, paused, with it in previous_tracks.
    const finished =
      s.paused && s.position === 0 && this.spStarted &&
      ((s.track_window?.previous_tracks ?? []).some((t) => t.id === cur?.id || t.uri === cur?.uri) || this.position > this.duration - 3);
    if (finished) {
      this.spStarted = false;
      return this.next(true);
    }
    if (!sameTrack) return;
    if (!s.paused) this.spStarted = true;
    this.playing = !s.paused;
    this.loading = !!s.loading;
    this.position = s.position / 1000;
    this.duration = s.duration / 1000;
    this.tick();
    this.changed();
  }

  // ---- Apple Music --------------------------------------------------------------------------------
  async musicKit() {
    this.mkReady ??= (async () => {
      const res = await fetch(`${API}/apple/token`);
      if (!res.ok) throw new MusicError("Apple Music isn't set up on this server.", "apple_off");
      const { token } = await res.json();
      if (!window.MusicKit) {
        const loaded = new Promise((resolve) => document.addEventListener("musickitloaded", resolve, { once: true }));
        await loadScript(MUSICKIT);
        if (!window.MusicKit?.configure) await Promise.race([loaded, sleep(15000)]);
      }
      await window.MusicKit.configure({ developerToken: token, app: { name: "Shadow", build: "3.5" } });
      const mk = window.MusicKit.getInstance();
      mk.volume = this.state.volume;
      const E = window.MusicKit.Events;
      mk.addEventListener(E.playbackStateDidChange, () => this.appleState());
      mk.addEventListener(E.playbackTimeDidChange, () => this.appleState());
      mk.addEventListener(E.mediaPlaybackError, (e) => this.backend === "apple" && this.backendFailed(new MusicError(e?.message || "Apple Music couldn't play this.", "playback")));
      this.mk = mk;
      return mk;
    })().catch((e) => {
      this.mkReady = null;
      throw e;
    });
    return this.mkReady;
  }

  async apple(path, params = {}) {
    const mk = await this.musicKit();
    const res = await mk.api.music(path, params);
    return res?.data ?? res;
  }
  async applePages(path, pick, max = 500) {
    const out = [];
    let next = path;
    while (next && out.length < max) {
      const page = await this.apple(next, next === path ? { limit: 100 } : {});
      for (const item of page?.data ?? []) {
        const t = pick(item);
        if (t) out.push(t);
      }
      next = page?.next ?? null;
    }
    return out;
  }

  appleState() {
    if (this.backend !== "apple" || !this.mk) return;
    const S = window.MusicKit.PlaybackStates;
    const st = this.mk.playbackState;
    if (st === S.completed || st === S.ended) {
      if (this.position > 0) return this.next(true);
      return;
    }
    this.playing = st === S.playing;
    if (this.playing) this.tick();
    this.loading = st === S.loading || st === S.waiting || st === S.seeking;
    this.position = this.mk.currentPlaybackTime || 0;
    this.duration = this.mk.currentPlaybackDuration || this.duration;
    this.changed();
  }

  // ---- free sources -------------------------------------------------------------------------------
  async fetchSongs(path) {
    const r = await fetch(API + path).catch(() => null);
    const data = await r?.json().catch(() => null);
    if (!r?.ok) throw new MusicError(data?.error ?? "Music isn't reachable right now. Try again in a moment.", "source");
    return data;
  }
  async searchFree(q, source) {
    return (await this.fetchSongs(`/search?${new URLSearchParams({ q, source })}`)).tracks;
  }
  /** What's popular: everything, or one of Apple's genre ids. */
  async top(genre = "") {
    return (await this.fetchSongs(`/top?${new URLSearchParams({ genre })}`)).tracks;
  }
  /** An artist's, album's or YouTube Music playlist's page: {kind, title, note, art, banner, songs, shelves}. */
  page(id) {
    return this.fetchSongs(`/page/${encodeURIComponent(id)}`);
  }
  /** The home page's shelves, the same for everyone. */
  async discover() {
    return (await this.fetchSongs("/discover")).shelves;
  }
  /** One song, then songs that go with it. */
  async playRadio(track) {
    this.play([track], 0);
    const songs = await this.related(track).catch(() => []); // the song itself still plays
    if (this.queue.length !== 1 || songKey(this.queue[0]) !== songKey(track)) return; // something else was started
    this.queue.push(...songs);
    this.order?.push(...songs);
    this.changed();
  }
  /** Songs that go with this one. */
  async related(track) {
    const seed = FREE_SOURCES.includes(track.provider) ? track : await this.matchFree(track);
    return (await this.fetchSongs(`/related/${seed.provider}/${encodeURIComponent(seed.id)}`)).tracks;
  }

  /** The same song on a free source, for an account track that can't play here. */
  async matchFree(track) {
    const key = songKey(track);
    if (this.matchCache.has(key)) return this.matchCache.get(key);
    const title = track.title.replace(/\s*[([](?:feat|ft|with)\.?[^)\]]*[)\]]/i, "").replace(/\s+-\s+(remaster|remastered).*/i, "");
    const q = `${track.artist.split(",")[0]} ${title}`;
    for (const source of await this.freeSources()) {
      try {
        const hits = await this.searchFree(q, source);
        if (!hits.length) continue;
        // Closest length wins among the first few (skips hour-long loops and covers of a different cut).
        const best =
          hits.slice(0, 5).find((h) => !track.duration || Math.abs(h.duration - track.duration) < 12) ??
          (source === "youtube" ? hits[0] : null);
        if (best) {
          this.matchCache.set(key, best);
          return best;
        }
      } catch {}
    }
    throw new MusicError(`Couldn't find "${track.title}" on a free source.`, "no_match");
  }

  streamUrl(track, alt = false) {
    if (track.provider === "youtube" && this.youtube === "invidious")
      return `/in/latest_version?id=${encodeURIComponent(track.id)}&itag=${alt ? 251 : 140}&local=true`;
    return `${API}/stream/${track.provider}/${encodeURIComponent(track.id)}`;
  }

  /** Has the server get the next song ready, so it starts right after this one. */
  async prepareNext() {
    const next = this.queue[this.index + 1];
    if (!next || this.playsInAccount(next)) return;
    try {
      const track = FREE_SOURCES.includes(next.provider) ? next : await this.matchFree(next);
      const r = await fetch(this.streamUrl(track), { headers: { Range: "bytes=0-1" } });
      await r.body?.cancel();
    } catch {}
  }

  bindAudio() {
    const a = this.audio;
    a.addEventListener("playing", () => {
      if (this.backend !== "audio") return;
      this.playing = true;
      this.loading = false;
      this.tick();
      this.changed();
    });
    a.addEventListener("pause", () => this.backend === "audio" && ((this.playing = false), this.changed()));
    a.addEventListener("waiting", () => this.backend === "audio" && ((this.loading = true), this.changed()));
    a.addEventListener("loadedmetadata", () => this.backend === "audio" && ((this.duration = a.duration || 0), this.changed()));
    a.addEventListener("ended", () => this.backend === "audio" && this.next(true));
    a.addEventListener("error", () => {
      if (this.backend !== "audio" || !a.src) return;
      const t = this.audioTrack;
      // Invidious: the other audio format once before giving up.
      if (t?.provider === "youtube" && this.youtube === "invidious" && !this.audioAlt) {
        this.audioAlt = true;
        a.src = this.streamUrl(t, true);
        a.play().catch(() => {});
        return;
      }
      this.backendFailed(new MusicError("This track couldn't be loaded.", "media"));
    });
  }

  // ---- data for the page --------------------------------------------------------------------------
  /** {songs, artists, albums, uploads}: every source in one answer. */
  async search(q) {
    const found = await this.fetchSongs(`/search?${new URLSearchParams({ q })}`);
    // With Spotify connected, a song Spotify also has plays there.
    if (this.playsInAccount({ provider: "spotify" }))
      found.songs = found.songs.map((t) => (t.uri ? { ...t, provider: "spotify", id: t.uri.split(":")[2] } : t));
    return found;
  }

  /** The signed-in account's playlists, with its saved songs first. */
  async playlists(provider = this.state.account) {
    if (provider === "spotify") {
      const lists = await this.spotifyPages("/me/playlists?limit=50", (p) =>
        p?.id ? { id: p.id, name: p.name, art: p.images?.[0]?.url ?? null, count: p.items?.total ?? p.tracks?.total ?? null } : null,
      200);
      return [{ id: "liked", name: "Liked Songs", liked: true }, ...lists];
    }
    if (provider === "apple") {
      const lists = await this.applePages("/v1/me/library/playlists", (p) =>
        p?.id ? { id: p.id, name: p.attributes?.name ?? "Playlist", art: appleArt(p.attributes?.artwork) } : null,
      300);
      return [{ id: "songs", name: "Library Songs", liked: true }, ...lists];
    }
    return [];
  }

  async playlistTracks(id, provider = this.state.account) {
    if (provider === "spotify") {
      if (id === "liked") return this.spotifyPages("/me/tracks?limit=50", (it) => spTrack(it?.track));
      return this.spotifyPages(`/playlists/${encodeURIComponent(id)}/items?limit=50&additional_types=track`, (it) => spTrack(it?.item ?? it?.track));
    }
    if (provider === "apple") {
      if (id === "songs") return this.applePages("/v1/me/library/songs", apTrack);
      return this.applePages(`/v1/me/library/playlists/${encodeURIComponent(id)}/tracks`, apTrack);
    }
    return [];
  }

  // ---- playback -----------------------------------------------------------------------------------
  /** Replaces the queue and starts at `index`. Call from a click, so browsers allow sound. */
  async play(tracks, index = 0) {
    this.queue = [...tracks];
    this.order = null;
    if (this.state.shuffle) index = this.shuffleRest(index);
    // Unlocks audio for later automatic track changes (autoplay rules want a gesture).
    this.audio.play().catch(() => {});
    this.spPlayer?.activateElement?.();
    return this.playIndex(index);
  }

  addToQueue(track) {
    this.queue.push(track);
    this.order?.push(track);
    if (this.index < 0) return this.playIndex(this.queue.length - 1);
    this.changed();
  }

  removeFromQueue(index) {
    if (index === this.index) return;
    const [track] = this.queue.splice(index, 1);
    if (this.order) this.order.splice(this.order.indexOf(track), 1);
    if (index < this.index) this.index--;
    this.changed();
  }

  /** Whether the song plays in the member's own Spotify or Apple Music, not as a match on a free source. */
  playsInAccount(track) {
    return (track.provider === "spotify" || track.provider === "apple") && !!this.state[track.provider] && !this.state.matchFree;
  }

  async playIndex(index) {
    const track = this.queue[index];
    if (!track) return this.stop();
    const run = (this.run = (this.run ?? 0) + 1);
    this.index = index;
    this.counted = false;
    this.prepared = false;
    this.error = null;
    this.position = 0;
    this.duration = track.duration || 0;
    this.loading = true;
    this.button && (this.button.hidden = false);
    this.changed();
    this.pauseOthers(null);
    try {
      this.youtube ??= (await this.config()).youtube;
      if (this.playsInAccount(track)) {
        try {
          if (track.provider === "spotify") await this.playSpotify(track);
          else await this.playApple(track);
          if (run !== this.run) return;
          return;
        } catch (e) {
          if (run !== this.run) return;
          if (["premium", "drm", "sdk", "network", "apple_off", "playback"].includes(e.code)) {
            if (e.code === "premium" || e.code === "drm") {
              this.state.matchFree = true;
              this.save();
            }
            toast(`${e.message} Playing it from a free source instead.`);
          } else throw e;
        }
      }
      const playable = FREE_SOURCES.includes(track.provider) ? track : await this.matchFree(track);
      if (run !== this.run) return;
      await this.playAudio(playable);
    } catch (e) {
      if (run !== this.run) return;
      if (e.name === "NotAllowedError") {
        // The browser wants a click first: stay paused on this song.
        this.loading = this.playing = false;
        return this.changed();
      }
      this.backendFailed(e);
    }
  }

  async playAudio(track) {
    this.pauseOthers("audio");
    this.backend = "audio";
    this.audioTrack = track;
    this.audioAlt = false;
    this.audio.src = this.streamUrl(track);
    this.audio.volume = this.state.volume;
    await this.audio.play();
  }

  async playSpotify(track) {
    const device = await this.spotifyDevice();
    this.pauseOthers("spotify");
    this.backend = "spotify";
    this.spStarted = false;
    await this.spotify(`/me/player/play?device_id=${encodeURIComponent(device)}`, { method: "PUT", body: { uris: [track.uri] } });
  }

  async playApple(track) {
    const mk = await this.musicKit();
    if (!mk.isAuthorized) await mk.authorize();
    this.pauseOthers("apple");
    this.backend = "apple";
    await mk.setQueue({ song: track.playId, startPlaying: true });
    if (!mk.isPlaying) await mk.play();
  }

  /** Stops every backend except `keep`. */
  pauseOthers(keep) {
    if (keep !== "audio" && !this.audio.paused) this.audio.pause();
    if (keep !== "spotify" && this.backend === "spotify") this.spPlayer?.pause().catch?.(() => {});
    if (keep !== "apple" && this.backend === "apple") this.mk?.pause();
    if (keep !== this.backend) this.backend = keep;
  }

  backendFailed(e) {
    this.loading = false;
    this.playing = false;
    this.error = e?.message || String(e);
    this.changed();
    // Skip a broken track, but don't spin through a whole queue that can't play.
    this.failures = (this.failures ?? 0) + 1;
    if (this.failures < 3 && this.index + 1 < this.queue.length) setTimeout(() => this.next(true), 1200);
    else toast(this.error);
  }

  /** While playing: counts a listen once (30 seconds, or half of a short song), then readies the next song. */
  progress() {
    if (!this.prepared && this.position > 5) {
      this.prepared = true;
      this.prepareNext();
    }
    if (this.counted || this.position < Math.min(30, (this.duration || 60) / 2)) return;
    this.counted = true;
    reportSong(this.queue[this.index]);
  }

  toggle() {
    if (this.index < 0) return;
    if (this.playing) return this.pause();
    return this.resume();
  }
  pause() {
    if (this.backend === "audio") this.audio.pause();
    else if (this.backend === "spotify") this.spPlayer?.pause();
    else if (this.backend === "apple") this.mk?.pause();
    this.playing = false;
    this.changed();
  }
  resume() {
    if (this.error && this.index >= 0) return this.playIndex(this.index);
    if (this.backend === "audio") this.audio.play().catch(() => {});
    else if (this.backend === "spotify") this.spPlayer?.resume();
    else if (this.backend === "apple") this.mk?.play();
    else if (this.index >= 0) return this.playIndex(this.index);
  }
  next(auto = false) {
    if (!auto) this.failures = 0;
    else if (!this.error) this.failures = 0;
    if (this.repeat === "one" && auto && !this.error) return this.playIndex(this.index);
    if (this.index + 1 < this.queue.length) return this.playIndex(this.index + 1);
    if (this.repeat === "all" && this.queue.length) return this.playIndex(0);
    this.playing = false;
    this.position = 0;
    this.changed();
  }
  prev() {
    if (this.position > 4) return this.seek(0);
    if (this.index > 0) return this.playIndex(this.index - 1);
    return this.seek(0);
  }
  seek(seconds) {
    seconds = Math.max(0, seconds);
    if (this.backend === "audio") this.audio.currentTime = seconds;
    else if (this.backend === "spotify") this.spPlayer?.seek(seconds * 1000);
    else if (this.backend === "apple") this.mk?.seekToTime(seconds);
    this.position = seconds;
    this.changed();
  }
  setVolume(v) {
    v = Math.min(1, Math.max(0, Number(v) || 0));
    this.state.volume = v;
    this.audio.volume = v;
    this.spPlayer?.setVolume(v).catch?.(() => {});
    if (this.mk) this.mk.volume = v;
    this.save();
    this.changed();
  }
  setRepeat(mode) {
    this.repeat = mode; // "off" | "all" | "one"
    this.changed();
  }
  /** Shuffles what isn't playing behind the song at `index`, and returns that song's new place. */
  shuffleRest(index) {
    this.order = [...this.queue];
    const current = this.queue[index];
    this.queue = [...(current ? [current] : []), ...shuffled(this.queue.filter((_, i) => i !== index))];
    return current ? 0 : -1;
  }
  setShuffle(on) {
    this.state.shuffle = on;
    this.save();
    if (on) this.index = this.shuffleRest(this.index);
    else if (this.order) {
      const current = this.queue[this.index];
      this.queue = this.order;
      this.order = null;
      this.index = this.queue.indexOf(current);
    }
    this.prepared = false;
    this.changed();
  }
  stop() {
    this.run = (this.run ?? 0) + 1;
    this.pauseOthers(null);
    this.audio.removeAttribute("src");
    this.audio.load();
    this.playing = false;
    this.loading = false;
    this.index = -1;
    this.queue = [];
    this.order = null;
    this.position = 0;
    this.error = null;
    if (this.button) this.button.hidden = true;
    hidePopover();
    this.changed();
  }

  /** Keeps the position moving while playing (Spotify and the audio element report it sparsely). */
  tick() {
    this.failures = 0; // something is playing: the broken-track streak is over
    if (this.ticker) return;
    let last = performance.now();
    this.ticker = setInterval(() => {
      const now = performance.now();
      if (!this.playing) {
        clearInterval(this.ticker);
        this.ticker = null;
        return;
      }
      if (this.backend === "audio") this.position = this.audio.currentTime;
      else if (this.backend === "spotify") this.position = Math.min(this.duration, this.position + (now - last) / 1000);
      else if (this.backend === "apple" && this.mk) this.position = this.mk.currentPlaybackTime || this.position;
      last = now;
      this.progress();
      this.changed();
    }, 500);
  }

  // ---- OS media keys / lock screen ----------------------------------------------------------------
  setupMediaSession() {
    const ms = navigator.mediaSession;
    if (!ms) return;
    const on = (action, fn) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {}
    };
    on("play", () => this.resume());
    on("pause", () => this.pause());
    on("nexttrack", () => this.next());
    on("previoustrack", () => this.prev());
    on("seekto", (d) => this.seek(d.seekTime));
  }
  updateMediaSession() {
    const ms = navigator.mediaSession;
    const t = this.queue[this.index];
    if (!ms) return;
    if (t?.id !== this.msTrack) {
      this.msTrack = t?.id;
      try {
        ms.metadata = t ? new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || "", artwork: t.art ? [{ src: artSrc(t.art), sizes: "300x300" }] : [] }) : null;
      } catch {}
    }
    try {
      ms.playbackState = !t ? "none" : this.playing ? "playing" : "paused";
    } catch {}
  }

  // ---- toolbar mini player ------------------------------------------------------------------------
  renderButton() {
    if (!this.button) return;
    this.button.hidden = this.index < 0;
    this.button.classList.toggle("playing", this.playing);
  }

  togglePanel(force) {
    if (!this.button) return;
    if (force === false || (force === undefined && popoverOpenFor(this.button))) return hidePopover();
    showPopover(this.button, (panel) => this.renderPanel(panel), { owner: this.button, width: 320 });
  }

  openPage() {
    hidePopover();
    const i = this.tabs.tabsArr?.findIndex?.((t) => /^shadow:\/\/music\b/.test(this.tabs.currentUrl?.(t) ?? ""));
    if (i >= 0 && this.tabs.switchTab) this.tabs.switchTab(i);
    else this.tabs.createTab("shadow://music");
  }

  renderPanel(panel = document.querySelector(".shadow-popover")) {
    if (!panel) return;
    const s = this.snapshot();
    const t = s.track;
    const icon = (d) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 -960 960 960");
      svg.setAttribute("width", "22");
      svg.setAttribute("height", "22");
      svg.classList.add("icons");
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", d);
      svg.append(p);
      return svg;
    };
    const seek = h("input", { type: "range", class: "music-range music-mini-seek", min: 0, step: 1, "aria-label": "Seek" });
    setRange(seek, Math.round(s.position), Math.max(1, Math.round(s.duration)));
    seek.addEventListener("input", () => setRange(seek, Number(seek.value), Number(seek.max)));
    seek.addEventListener("change", () => this.seek(Number(seek.value)));
    const vol = h("input", { type: "range", class: "music-range music-mini-volume", min: 0, step: 0.01, title: "Volume", "aria-label": "Volume" });
    setRange(vol, s.volume);
    vol.addEventListener("input", () => {
      setRange(vol, Number(vol.value));
      this.setVolume(Number(vol.value));
    });
    panel.replaceChildren(
      h(
        "div",
        { class: "music-mini" },
        h(
          "div",
          { class: "music-mini-head" },
          t?.art ? h("img", { class: "music-mini-art", src: artSrc(t.art), alt: "", onerror: (e) => (e.target.style.visibility = "hidden") }) : h("div", { class: "music-mini-art" }),
          h(
            "div",
            { class: "music-mini-text" },
            h("div", { class: "music-mini-title", title: t?.title ?? "" }, cipherText(t?.title ?? "Nothing playing")),
            h("div", { class: "music-mini-artist" }, cipherText(t ? `${t.artist}${s.backend === "audio" && !FREE_SOURCES.includes(t.provider) ? ` · via ${SOURCE_NAMES[this.audioTrack?.provider] ?? "a free source"}` : ""}` : "")),
            s.error ? h("div", { class: "music-mini-error" }, cipherText(s.error)) : null,
          ),
        ),
        h("div", { class: "music-mini-times" }, h("span", {}, cipherText(fmtTime(s.position))), seek, h("span", {}, cipherText(fmtTime(s.duration)))),
        h(
          "div",
          { class: "music-mini-controls" },
          h("button", { type: "button", title: "Previous", onclick: () => this.prev() }, icon("M220-240v-480h80v480h-80Zm520 0L380-480l360-240v480Z")),
          h(
            "button",
            { type: "button", class: "music-mini-play", title: s.playing ? "Pause" : "Play", onclick: () => this.toggle() },
            icon(s.playing ? "M560-200v-560h160v560H560Zm-320 0v-560h160v560H240Z" : "M320-200v-560l440 280-440 280Z"),
          ),
          h("button", { type: "button", title: "Next", onclick: () => this.next() }, icon("M660-240v-480h80v480h-80Zm-440 0v-480l360 240-360 240Z")),
          vol,
        ),
        h(
          "div",
          { class: "music-mini-foot" },
          h("button", { type: "button", onclick: () => this.openPage() }, cipherText("Open Music")),
          h("button", { type: "button", onclick: () => this.stop() }, cipherText("Stop")),
        ),
      ),
    );
  }
}
