// shadow://music (public/music.html). The player itself lives in the shell (music.js); this page is its
// big face: home, search, the queue, and playlists kept in the Shadow account.
import { h, svgIcon } from "/assets/js/ui.js";
import { cipherText } from "/assets/js/cipher-text.js";
import { artSrc, fmtTime, setRange, shuffled, songKey, SOURCE_NAMES } from "/assets/js/music.js";
import { getAccount, musicAccount, openAccount } from "/assets/js/shadow-account.js";

const shell = (() => {
  try {
    return parent !== window && parent.tabs?.music ? parent : null;
  } catch {
    return null;
  }
})();
const music = shell?.tabs.music;
const ui = (() => {
  try {
    return window.top.shadowUI;
  } catch {
    return null;
  }
})();
const $ = (id) => document.getElementById(id);
const C = (text) => cipherText(String(text ?? ""));

const ICON = {
  home: "M240-200h120v-240h240v240h120v-360L480-740 240-560v360Zm-80 80v-480l320-240 320 240v480H520v-240h-80v240H160Z",
  search: "M784-120 532-372q-30 24-69 38t-83 14q-109 0-184.5-75.5T120-580q0-109 75.5-184.5T380-840q109 0 184.5 75.5T640-580q0 44-14 83t-38 69l252 252-56 56ZM380-400q75 0 127.5-52.5T560-580q0-75-52.5-127.5T380-760q-75 0-127.5 52.5T200-580q0 75 52.5 127.5T380-400Z",
  add: "M440-440H200v-80h240v-240h80v240h240v80H520v240h-80v-240Z",
  link: "M440-280H280q-83 0-141.5-58.5T80-480q0-83 58.5-141.5T280-680h160v80H280q-50 0-85 35t-35 85q0 50 35 85t85 35h160v80ZM320-440v-80h320v80H320Zm200 160v-80h160q50 0 85-35t35-85q0-50-35-85t-85-35H520v-80h160q83 0 141.5 58.5T880-480q0 83-58.5 141.5T680-280H520Z",
  play: "M320-200v-560l440 280-440 280Z",
  pause: "M560-200v-560h160v560H560Zm-320 0v-560h160v560H240Z",
  prev: "M220-240v-480h80v480h-80Zm520 0L380-480l360-240v480Z",
  next: "M660-240v-480h80v480h-80Zm-440 0v-480l360 240-360 240Z",
  shuffle: "M560-160v-80h104L537-367l57-57 126 126v-102h80v240H560Zm-344 0-56-56 504-504H560v-80h240v240h-80v-104L216-160Zm151-377L160-744l56-56 207 207-56 56Z",
  repeat: "M280-80 120-240l160-160 56 58-62 62h406v-160h80v240H274l62 62-56 58Zm-80-440v-240h486l-62-62 56-58 160 160-160 160-56-58 62-62H280v160h-80Z",
  repeatOne: "M460-360v-180h-60v-60h120v240h-60ZM280-80 120-240l160-160 56 58-62 62h406v-160h80v240H274l62 62-56 58Zm-80-440v-240h486l-62-62 56-58 160 160-160 160-56-58 62-62H280v160h-80Z",
  queue: "M120-320v-80h280v80H120Zm0-160v-80h440v80H120Zm0-160v-80h440v80H120Zm520 480v-320l240 160-240 160Z",
  queueAdd: "M120-320v-80h280v80H120Zm0-160v-80h440v80H120Zm0-160v-80h440v80H120Zm520 480v-160H480v-80h160v-160h80v160h160v80H720v160h-80Z",
  volume: "M560-131v-82q90-26 145-100t55-168q0-94-55-168T560-749v-82q124 28 202 125.500T840-481q0 127-78 224.500T560-131ZM120-360v-240h160l200-200v640L280-360H120Zm440 40v-322q47 22 73.500 66t26.500 96q0 51-26.500 94.500T560-320Z",
  muted: "M792-56 671-177q-25 16-53 27.500T560-131v-82q14-5 27.500-10t25.500-12L480-368v208L280-360H120v-240h128L56-792l56-56 736 736-56 56Zm-8-232-58-58q17-31 25.500-65t8.500-70q0-94-55-168T560-749v-82q124 28 202 125.500T840-481q0 53-14.500 102T784-288ZM480-592 376-696l104-104v208Z",
  more: "M240-400q-33 0-56.500-23.500T160-480q0-33 23.500-56.500T240-560q33 0 56.500 23.500T320-480q0 33-23.500 56.500T240-400Zm240 0q-33 0-56.500-23.500T400-480q0-33 23.500-56.500T480-560q33 0 56.500 23.500T560-480q0 33-23.500 56.500T480-400Zm240 0q-33 0-56.500-23.500T640-480q0-33 23.500-56.500T720-560q33 0 56.500 23.500T800-480q0 33-23.500 56.500T720-400Z",
  heart: "m480-120-58-52q-101-91-167-157T150-447.500Q111-500 95.500-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.500 90T810-447.500Q771-395 705-329T538-172l-58 52Z",
  heartLine: "m480-120-58-52q-101-91-167-157T150-447.500Q111-500 95.500-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.500 90T810-447.500Q771-395 705-329T538-172l-58 52Zm0-108q96-86 158-147.500t98-107q36-45.500 50-81t14-70.500q0-60-40-100t-100-40q-47 0-87 26.500T518-680h-76q-15-41-55-67.500T300-774q-60 0-100 40t-40 100q0 35 14 70.500t50 81q36 45.500 98 107T480-228Z",
  note: "M400-120q-66 0-113-47t-47-113q0-66 47-113t113-47q23 0 42.500 5.500T480-418v-422h240v160H560v400q0 66-47 113t-113 47Z",
  radio: "M480-80q-83 0-156-31.500T197-197q-54-54-85.500-127T80-480q0-83 31.500-156T197-763q54-54 127-85.500T480-880q83 0 156 31.500T763-763q54 54 85.500 127T880-480q0 83-31.500 156T763-197q-54 54-127 85.500T480-80Zm0-240q66 0 113-47t47-113q0-66-47-113t-113-47q-66 0-113 47t-47 113q0 66 47 113t113 47Z",
  person: "M480-480q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 66-47 113t-113 47ZM160-160v-112q0-34 17.500-62.500T224-378q62-31 126-46.500T480-440q66 0 130 15.500T736-378q29 15 46.500 43.500T800-272v112H160Z",
  remove: "M200-440v-80h560v80H200Z",
  back: "M560-240 320-480l240-240 56 56-184 184 184 184-56 56Z",
  forward: "M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z",
  panel: "M200-120q-33 0-56.500-23.500T120-200v-560q0-33 23.500-56.500T200-840h560q33 0 56.500 23.500T840-760v560q0 33-23.500 56.500T760-120H200Zm0-80h360v-560H200v560Z",
  close: "m256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z",
};
// Apple's genre ids (its public charts); the colour is the tile's.
const GENRES = [
  ["18", "Hip-Hop"], ["14", "Pop"], ["15", "R&B / Soul"], ["21", "Rock"],
  ["20", "Alternative"], ["7", "Electronic"], ["17", "Dance"], ["6", "Country"],
  ["12", "Latin"], ["11", "Jazz"], ["5", "Classical"], ["1153", "Metal"],
];

const label = (button, icon, title, size = 20) => {
  button.replaceChildren(svgIcon(icon, size));
  if (title) {
    button.title = title;
    button.setAttribute("aria-label", title);
  }
};
const picture = (url, className) =>
  h("span", { class: className }, svgIcon(ICON.note, 20), url && h("img", { src: artSrc(url), alt: "", loading: "lazy", onerror: (e) => e.target.remove() }));
/** A picture's main colour, for the backgrounds behind it; null when it can't be read. */
const tints = new Map();
function tintOf(url) {
  if (!url) return Promise.resolve(null);
  if (!tints.has(url)) tints.set(url, (async () => {
    const img = new Image();
    img.src = artSrc(url);
    await img.decode();
    const canvas = h("canvas", { width: 16, height: 16 }), draw = canvas.getContext("2d");
    draw.drawImage(img, 0, 0, 16, 16);
    const { data } = draw.getImageData(0, 0, 16, 16);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      const rgb = [data[i], data[i + 1], data[i + 2]];
      const weight = 4 + Math.max(...rgb) - Math.min(...rgb); // vivid pixels decide
      rgb.forEach((v, n) => (sum[n] += v * weight));
    }
    const top = Math.max(...sum, 1);
    // Even brightness, so white text stays readable; a grey picture gets a dark grey, not a washed-out one.
    const level = 60 + 110 * Math.min(1, ((top - Math.min(...sum)) / top) * 3);
    return `rgb(${sum.map((v) => Math.round((v / top) * level)).join(" ")})`;
  })().catch(() => null));
  return tints.get(url);
}
const tint = (el, url) => (tintOf(url).then((color) => color && el.style.setProperty("--tint", color)), el);
const count = (n) => `${n} ${n === 1 ? "song" : "songs"}`;
const toast = (text) => ui?.toast(text);
/** The shell's menu, which covers the whole window: at a point of this page. */
function openMenu(event, items) {
  let x = event.clientX, y = event.clientY;
  if (!x && !y) ({ left: x, bottom: y } = event.currentTarget.getBoundingClientRect()); // opened with the keyboard
  for (let w = window; w !== window.top; w = w.parent) {
    const frame = w.frameElement.getBoundingClientRect();
    x += frame.left;
    y += frame.top;
  }
  ui?.showMenu(x, y, items);
}

if (music) start();
else {
  $("player").hidden = true;
  $("search-form").hidden = true;
  $("view").append(h("p", { class: "music-note" }, C("Open this page inside Shadow to play music.")));
}
try {
  parent.updateOmni();
  parent.setTab();
} catch {}

async function start() {
  const config = await music.config();
  let account = await getAccount();
  let library = null; // {playlists, liked: Set of song keys, recent, seeds, artists}
  let connected = []; // [{provider, lists}] of Spotify / Apple Music
  let view = { kind: "home" };
  let shown = []; // the songs of the list on screen
  const trail = []; // the views Back returns to
  let run = 0; // a newer view cancels an older one's loading

  // ---- the account's library ----------------------------------------------------------------------
  async function loadLibrary() {
    if (!account.signedIn) return (library = null);
    const data = await musicAccount("/");
    library = { ...data, liked: new Set(data.liked) };
  }
  const refreshLibrary = () => loadLibrary().then(renderSide, (e) => toast(e.message));
  /** Runs a change to the library; asks to sign in first when needed. */
  async function change(path, body, done) {
    if (!account.signedIn) {
      if (!account.enabled) return void toast("Playlists need a Shadow account, and this site has no accounts.");
      if (await ui.confirmDialog("Sign in to Shadow", "Playlists and liked songs are kept in your Shadow account, so they follow you to every device.", { confirm: "Sign in" })) openAccount();
      return;
    }
    try {
      const result = await musicAccount(path, body);
      if (done) toast(done);
      await refreshLibrary();
      return result;
    } catch (e) {
      toast(e.message);
    }
  }
  async function like(song) {
    const key = songKey(song);
    const on = !library?.liked.has(key);
    await change("/playlists/liked", on ? { add: [song] } : { remove: key }, on ? "Added to Liked Songs." : "Removed from Liked Songs.");
    if (view.id === "liked" && view.kind === "playlist") return render();
    markSongs();
  }
  async function newPlaylist(songs = [], name = "") {
    if (account.signedIn) {
      name = await ui.promptDialog("New playlist", { label: "Name", value: name, placeholder: "My playlist", confirm: "Create" });
      if (!name?.trim()) return;
    }
    const made = await change("/playlists", { name, add: songs }, songs.length ? `Saved ${count(songs.length)} to a new playlist.` : "");
    if (made && !songs.length) go({ kind: "playlist", id: made.id });
  }
  async function renamePlaylist(list) {
    const name = await ui.promptDialog("Rename playlist", { label: "Name", value: list.name });
    if (!name?.trim()) return;
    await change(`/playlists/${list.id}`, { name });
    if (view.id === list.id) render();
  }
  async function deletePlaylist(list) {
    if (!(await ui.confirmDialog(`Delete "${list.name}"?`, "This removes it from your account on every device.", { confirm: "Delete", danger: true }))) return;
    if ((await change(`/playlists/${list.id}`, { delete: true }, "Playlist deleted.")) && view.id === list.id) go({ kind: "home" });
  }
  async function addTo(list, song) {
    const result = await change(`/playlists/${list.id}`, { add: [song] });
    if (result) toast(result.added ? `Added to ${list.name}.` : `Already in ${list.name}, or it's full.`);
  }

  // ---- sidebar ------------------------------------------------------------------------------------
  const playlistMenu = (list) => [
    { label: "Rename", onclick: () => renamePlaylist(list) },
    { label: "Delete", onclick: () => deletePlaylist(list) },
  ];
  function sideRow({ name, note, art, liked, target, menu }) {
    const active = view.kind === target.kind && view.id === target.id && view.provider === target.provider;
    return h("button", {
      type: "button", class: "music-playlist" + (active ? " active" : ""), title: name, "aria-current": active ? "page" : null, onclick: () => go(target),
      oncontextmenu: (e) => { e.preventDefault(); if (menu) openMenu(e, menu); },
    },
      liked ? h("span", { class: "music-art music-liked" }, svgIcon(ICON.heart, 18)) : picture(art, "music-art"),
      h("span", { class: "music-row-text" }, h("span", { class: "music-row-title" }, C(name)), h("span", { class: "music-row-sub" }, C(note))));
  }
  function renderSide() {
    $("nav-home").classList.toggle("active", view.kind === "home");
    $("nav-search").classList.toggle("active", view.kind === "search");
    const rows = [];
    if (library) for (const p of library.playlists) rows.push(sideRow({ ...p, note: `Playlist · ${count(p.count)}`, target: { kind: "playlist", id: p.id }, menu: p.liked ? null : playlistMenu(p) }));
    else rows.push(h("div", { class: "music-invite" },
      h("strong", {}, C(account.enabled ? "Make your first playlist" : "Playlists are off here")),
      h("p", {}, C(account.enabled ? "Sign in and your playlists and liked songs follow you to every device." : "This site has no Shadow accounts to keep them in.")),
      account.enabled && h("button", { type: "button", class: "music-pill", onclick: openAccount }, C("Sign in"))));
    for (const { provider, lists, error } of connected) {
      rows.push(h("h3", { class: "music-side-title" }, C(SOURCE_NAMES[provider])));
      if (error) rows.push(h("p", { class: "music-note" }, C(error)));
      for (const p of lists) rows.push(sideRow({ ...p, note: p.count == null ? SOURCE_NAMES[provider] : count(p.count), target: { kind: "service", provider, id: p.id, name: p.name, art: p.art } }));
    }
    $("playlists").replaceChildren(...rows);
  }
  async function loadConnected() {
    const on = music.snapshot().connected;
    connected = await Promise.all(["spotify", "apple"].filter((p) => on[p] && config[p]).map(async (provider) => {
      try {
        return { provider, lists: await music.playlists(provider) };
      } catch (e) {
        return { provider, lists: [], error: e.message };
      }
    }));
    renderSide();
  }
  function servicesMenu(event) {
    const s = music.snapshot();
    const row = (provider) => config[provider] && {
      label: `${s.connected[provider] ? "Disconnect" : "Connect"} ${SOURCE_NAMES[provider]}`,
      onclick: async () => {
        try {
          await (s.connected[provider] ? music.disconnect(provider) : music.connect(provider));
        } catch (e) {
          if (e.code !== "cancelled") toast(e.message);
        }
        loadConnected();
      },
    };
    const items = [row("spotify"), row("apple")].filter(Boolean);
    if (s.connected.spotify || s.connected.apple)
      items.push({ separator: true }, { label: "Play those songs from free sources", title: "Playing in the browser needs Spotify Premium or an Apple Music subscription", checked: s.matchFree, onclick: () => music.setMatchFree(!s.matchFree) });
    openMenu(event, items.length ? items : [{ header: true, label: "Spotify and Apple Music aren't set up on this server" }]);
  }

  // ---- songs --------------------------------------------------------------------------------------
  const openArtist = (name, id) => (id ? go({ kind: "page", id }) : search(name.split(/, | & /)[0]));
  function songMenu(song, index) {
    const own = library?.playlists.filter((p) => !p.liked) ?? [];
    const key = songKey(song);
    return [
      { label: "Add to queue", icon: ICON.queueAdd, onclick: () => (music.addToQueue(song), toast("Added to queue.")) },
      { label: "Add to playlist", icon: ICON.add, submenu: () => [
        { label: "New playlist", onclick: () => newPlaylist([song], song.title) },
        { separator: true },
        ...own.map((p) => ({ label: p.name, onclick: () => addTo(p, song) })),
      ] },
      { label: library?.liked.has(key) ? "Remove from Liked Songs" : "Like", icon: ICON.heart, onclick: () => like(song) },
      { separator: true },
      { label: "Start radio", icon: ICON.radio, onclick: () => go({ kind: "mix", seed: song }) },
      song.artist && { label: "Go to artist", icon: ICON.person, onclick: () => openArtist(song.artist, song.artistId) },
      song.albumId && { label: "Go to album", icon: ICON.note, onclick: () => go({ kind: "page", id: song.albumId }) },
      { separator: true },
      view.kind === "playlist" && view.id !== "liked" && { label: "Remove from this playlist", icon: ICON.remove, onclick: async () => { await change(`/playlists/${view.id}`, { remove: key }); render(); } },
      view.kind === "queue" && index !== music.snapshot().index && { label: "Remove from queue", icon: ICON.remove, onclick: () => music.removeFromQueue(index) },
    ].filter(Boolean);
  }
  const playAt = (songs, i) => {
    const s = music.snapshot();
    if (songs === s.queue || view.kind === "queue") return i === s.index ? music.toggle() : music.playIndex(i);
    return s.track && songKey(s.track) === songKey(songs[i]) ? music.toggle()
      : view.kind === "search" ? music.playRadio(songs[i]) // the other results are mostly the same song again
      : music.play(songs, i);
  };
  const playAll = (songs) => songs.length && music.play(songs, music.snapshot().shuffle ? Math.floor(Math.random() * songs.length) : 0);
  /** What a song's element needs for markSongs and its right-click menu. */
  const songProps = (song, i, name) => ({ class: name, dataset: { song: songKey(song), at: i }, oncontextmenu: (e) => { e.preventDefault(); openMenu(e, songMenu(song, i)); } });
  const artistLink = (song) => song.artist && h("button", { type: "button", class: "music-row-sub music-link", onclick: () => openArtist(song.artist, song.artistId) }, C(song.artist));

  function songRow(song, i, songs) {
    return h("div", { ...songProps(song, i, "music-row"), ondblclick: (e) => !e.target.closest("button") && playAt(songs, i) },
      h("button", { type: "button", class: "music-row-play", onclick: () => playAt(songs, i) }, h("span", { class: "music-row-num" }, C(i + 1)), h("span", { class: "music-row-state" })),
      picture(song.art, "music-art"),
      h("span", { class: "music-row-text" }, h("span", { class: "music-row-title", title: song.title }, C(song.title)), artistLink(song)),
      song.albumId ? h("button", { type: "button", class: "music-row-album music-link", onclick: () => go({ kind: "page", id: song.albumId }) }, C(song.album)) : h("span", { class: "music-row-album" }, C(song.album)),
      h("button", { type: "button", class: "music-icon music-heart", onclick: () => like(song) }),
      h("span", { class: "music-row-time" }, C(song.duration ? fmtTime(song.duration) : "")),
      h("button", { type: "button", class: "music-icon music-row-more", title: "More", "aria-label": `More for ${song.title}`, onclick: (e) => openMenu(e, songMenu(song, i)) }, svgIcon(ICON.more, 20)));
  }
  /** Marks what's playing and what's liked, without redrawing the list. */
  function markSongs() {
    const s = music.snapshot();
    const playing = s.track && songKey(s.track);
    for (const el of $("view").querySelectorAll("[data-song]")) {
      const current = el.dataset.song === playing && (view.kind !== "queue" || Number(el.dataset.at) === s.index);
      el.classList.toggle("current", current);
      const state = el.querySelector(".music-row-state");
      if (state) {
        state.replaceChildren(svgIcon(current && s.playing ? ICON.pause : ICON.play, 20));
        state.closest("button").setAttribute("aria-label", `${current && s.playing ? "Pause" : "Play"} ${el.querySelector(".music-row-title")?.title ?? ""}`);
      }
      const heart = el.querySelector(".music-heart");
      if (heart) paintHeart(heart, !!library?.liked.has(el.dataset.song));
    }
    for (const heart of [$("btn-like"), $("aside").querySelector(".music-heart")]) {
      if (!heart) continue;
      heart.hidden = !s.track;
      if (s.track) paintHeart(heart, !!library?.liked.has(playing));
    }
  }
  function paintHeart(button, on) {
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", String(on));
    label(button, on ? ICON.heart : ICON.heartLine, on ? "Remove from Liked Songs" : "Save to Liked Songs", 20);
  }

  // ---- building blocks ----------------------------------------------------------------------------
  const songTable = (songs, compact = false) => {
    shown = songs;
    return h("div", { class: "music-rows" + (compact ? " compact" : "") }, ...songs.map(songRow));
  };
  const note = (text) => h("p", { class: "music-note" }, C(text));
  const pill = (text, onclick) => h("button", { type: "button", class: "music-pill quiet", onclick }, C(text));
  const section = (title, body, action) => h("section", { class: "music-shelf" }, h("div", { class: "music-shelf-head" }, h("h2", {}, C(title)), action), body);
  /** A row of cards that scrolls sideways, with arrows instead of a scrollbar. */
  function carousel(title, name, items) {
    const row = h("div", { class: name }, ...items);
    const arrow = (icon, text, way) => h("button", { type: "button", class: "music-icon music-arrow", title: text, "aria-label": `${text}: ${title}`, onclick: () => row.scrollBy({ left: way * row.clientWidth * 0.85, behavior: "smooth" }) }, svgIcon(icon, 22));
    const arrows = h("div", { class: "music-arrows" }, arrow(ICON.back, "Back", -1), arrow(ICON.forward, "Forward", 1));
    const fit = () => {
      arrows.hidden = row.scrollWidth <= row.clientWidth + 4;
      arrows.firstChild.disabled = row.scrollLeft < 4;
      arrows.lastChild.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 4;
    };
    row.addEventListener("scroll", fit, { passive: true });
    new ResizeObserver(fit).observe(row);
    return section(title, row, arrows);
  }
  /** An album, playlist, artist or mix: opens on click, plays from its button. */
  function card({ kind, title, note, art, open, songs }) {
    return h("div", { class: "music-card" + (kind === "artist" ? " round" : "") + (kind === "mix" ? " mix" : "") },
      h("button", { type: "button", class: "music-card-open", onclick: () => go(open), title },
        kind === "mix" ? tint(h("span", { class: "music-cover" }, picture(art, "music-cover"), h("b", {}, C(title))), art) : picture(art, "music-cover"),
        h("span", { class: "music-row-title" }, C(title)), h("span", { class: "music-row-sub" }, C(note))),
      h("button", { type: "button", class: "music-play", title: `Play ${title}`, "aria-label": `Play ${title}`, onclick: () => songs().then(playAll).catch((e) => toast(e.message)) }, svgIcon(ICON.play, 24)));
  }
  const pageCard = (item) => card({ ...item, open: { kind: "page", id: item.id }, songs: async () => (await music.page(item.id)).songs });
  const pageShelf = ({ title, items }) => carousel(title, "music-cards", items.map(pageCard));
  const mixCard = (seed) => card({ kind: "mix", title: `${seed.artist.split(/, | & /)[0]} Mix`, note: `Inspired by ${seed.title}`, art: seed.art, open: { kind: "mix", seed }, songs: async () => [seed, ...(await music.related(seed))] });
  const songCards = (title, songs) => carousel(title, "music-cards", songs.map((song, i) =>
    h("div", songProps(song, i, "music-card"),
      h("button", { type: "button", class: "music-card-open", onclick: () => playAt(songs, i) }, picture(song.art, "music-cover"),
        h("span", { class: "music-row-title", title: song.title }, C(song.title)), h("span", { class: "music-play music-row-state" })),
      artistLink(song))));
  /** Songs in columns of four, with their place in the chart. */
  const chart = (title, songs) => carousel(title, "music-chart", songs.map((song, i) =>
    h("div", songProps(song, i, "music-chart-item"),
      h("button", { type: "button", class: "music-chart-art", onclick: () => playAt(songs, i) }, picture(song.art, "music-art"), h("span", { class: "music-row-state" })),
      h("span", { class: "music-chart-num" }, C(i + 1)),
      h("span", { class: "music-row-text" }, h("span", { class: "music-row-title", title: song.title }, C(song.title)), artistLink(song)),
      h("button", { type: "button", class: "music-icon music-row-more", title: "More", "aria-label": `More for ${song.title}`, onclick: (e) => openMenu(e, songMenu(song, i)) }, svgIcon(ICON.more, 20)))));
  const genreTiles = () => section("Browse all", h("div", { class: "music-genres" }, ...GENRES.map(([id, name]) => {
    const tile = h("button", { type: "button", class: "music-genre", onclick: () => go({ kind: "genre", id, name }) }, h("span", {}, C(name)));
    music.top(id).then(([song]) => song && tile.append(picture(song.art, "music-art")), () => {});
    return tile;
  })));
  const skeleton = () => h("div", { class: "music-skeleton", role: "status", "aria-label": "Loading" }, ...Array.from({ length: 6 }, () => h("span")));

  const heroOf = ({ kind, title, about, art, liked, banner, round }) => {
    const head = h("header", { class: "music-hero" + (banner ? " wide" : "") },
      banner && h("img", { class: "music-banner", src: artSrc(banner), alt: "" }),
      liked ? h("span", { class: "music-cover music-liked" }, svgIcon(ICON.heart, 80)) : banner || !art ? null : picture(art, "music-cover" + (round ? " round" : "")),
      h("div", { class: "music-hero-text" }, h("span", {}, C(kind)), h("h1", { class: title.length > 26 ? "long" : "" }, C(title)), h("p", {}, ...[about].flat())));
    if (!liked) tint(head, art);
    return head;
  };
  const listActions = (songs, ...more) => h("div", { class: "music-actions" },
    songs.length > 0 && h("button", { type: "button", class: "music-play music-play-big", title: "Play", "aria-label": "Play", onclick: () => playAll(songs) }, svgIcon(ICON.play, 30)),
    songs.length > 1 && h("button", { type: "button", class: "music-icon", title: "Shuffle play", "aria-label": "Shuffle play", onclick: () => music.play(shuffled(songs), 0) }, svgIcon(ICON.shuffle, 26)), ...more);
  const saveButton = (songs, name) => songs.length > 0 && pill("Save as playlist", () => newPlaylist(songs, name));

  // ---- views --------------------------------------------------------------------------------------
  /** The big picture at the top of home. */
  function feature({ kicker, title, about, art, open, songs }) {
    return tint(h("section", { class: "music-feature" },
      h("img", { class: "music-feature-back", src: artSrc(art), alt: "" }),
      picture(art, "music-cover"),
      h("div", { class: "music-feature-text" }, h("span", {}, C(kicker)), h("h1", { class: title.length > 26 ? "long" : "" }, C(title)), h("p", {}, C(about)),
        h("div", { class: "music-feature-actions" },
          h("button", { type: "button", class: "music-pill", onclick: () => songs().then(playAll).catch((e) => toast(e.message)) }, svgIcon(ICON.play, 20), C("Play")),
          pill("Open", () => go(open))))), art);
  }
  /** One song per artist, so the mixes differ. Not SoundCloud's: there the artist is whoever uploaded it. */
  const mixSeeds = () => {
    const by = new Map();
    for (const song of [...library.seeds, ...library.recent]) if (song.provider !== "soundcloud" && song.artist && song.art && !by.has(song.artist)) by.set(song.artist, song);
    return [...by.values()].slice(0, 8);
  };
  function home() {
    const token = run;
    const slot = (load, build) => {
      const box = h("div", {}, skeleton());
      load.then((data) => {
        if (token !== run) return;
        box.replaceChildren(...[build(data)].flat().filter(Boolean));
        markSongs();
      }, () => box.remove());
      return box;
    };
    const parts = [];
    const discover = music.discover(), top = music.top();
    const mixes = library ? mixSeeds() : [];
    if (mixes.length) {
      const [seed] = mixes;
      parts.push(feature({ kicker: "Made for you", title: `${seed.artist.split(/, | & /)[0]} Mix`, about: `Songs that go with ${seed.title}, picked from what you play.`, art: seed.art, open: { kind: "mix", seed }, songs: async () => [seed, ...(await music.related(seed))] }));
    } else parts.push(slot(discover, (shelves) => {
      const album = shelves.find((s) => s.items[0].kind === "album")?.items.find((item) => item.art);
      return album && feature({ kicker: "Top album", title: album.title, about: album.note, art: album.art, open: { kind: "page", id: album.id }, songs: async () => (await music.page(album.id)).songs });
    }));
    if (library?.playlists.some((p) => p.count)) parts.push(h("div", { class: "music-quick" }, ...library.playlists.slice(0, 6).map((p) =>
      h("button", { type: "button", class: "music-quick-item", onclick: () => go({ kind: "playlist", id: p.id }) },
        p.liked ? h("span", { class: "music-art music-liked" }, svgIcon(ICON.heart, 22)) : picture(p.art, "music-art"), h("span", { class: "music-row-title" }, C(p.name))))));
    if (mixes.length > 1) parts.push(carousel("Made for you", "music-cards", mixes.map(mixCard)));
    if (library?.recent.length) parts.push(songCards("Jump back in", library.recent));
    parts.push(slot(top, (songs) => chart("Top songs right now", songs)));
    const known = library?.artists.filter((a) => a.id && !/, | & /.test(a.name)) ?? [];
    if (known.length > 2) parts.push(pageShelf({ title: "Your top artists", items: known.map((a) => ({ kind: "artist", id: a.id, title: a.name, note: "Artist", art: a.art })) }));
    parts.push(slot(discover, (shelves) => shelves.map(pageShelf)), genreTiles());
    return parts;
  }

  function topResult(found) {
    const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const [artist] = found.artists, [song] = found.songs;
    if (artist && plain(artist.title).startsWith(plain(view.q)))
      return tint(h("div", { class: "music-best" }, picture(artist.art, "music-cover round"), h("strong", {}, C(artist.title)), h("span", { class: "music-row-sub" }, C("Artist")),
        h("button", { type: "button", class: "music-best-open", "aria-label": artist.title, onclick: () => go({ kind: "page", id: artist.id }) }),
        h("button", { type: "button", class: "music-play music-play-big", "aria-label": `Play ${artist.title}`, onclick: () => music.page(artist.id).then((p) => playAll(p.songs), (e) => toast(e.message)) }, svgIcon(ICON.play, 28))), artist.art);
    return tint(h("div", songProps(song, 0, "music-best"), picture(song.art, "music-cover"), h("strong", { class: "music-row-title", title: song.title }, C(song.title)), h("span", { class: "music-row-sub" }, C(`Song · ${song.artist}`)),
      h("button", { type: "button", class: "music-best-open", onclick: () => playAt(found.songs, 0) }, h("span", { class: "music-play music-play-big music-row-state" }))), song.art);
  }
  async function searchView() {
    if (!view.q) return [genreTiles()];
    const found = await music.search(view.q);
    const all = (which) => pill("Show all", () => go({ ...view, which }));
    if (view.which) return [h("h1", { class: "music-title" }, C(view.which === "songs" ? `Songs for "${view.q}"` : `SoundCloud uploads for "${view.q}"`)), songTable(found[view.which])];
    const parts = [];
    if (found.songs.length) parts.push(h("div", { class: "music-results" }, section("Top result", topResult(found)), section("Songs", songTableOf(found.songs, 4), found.songs.length > 4 && all("songs"))));
    if (found.artists.length) parts.push(pageShelf({ title: "Artists", items: found.artists }));
    if (found.albums.length) parts.push(pageShelf({ title: "Albums", items: found.albums }));
    if (found.uploads.length) parts.push(section("Remixes and uploads from SoundCloud", songTableOf(found.uploads, 5), all("uploads")));
    return parts.length ? parts : [note(`Nothing matches "${view.q}".`)];
  }
  /** The first few of a list. */
  const songTableOf = (songs, n) => h("div", { class: "music-rows compact" }, ...songs.slice(0, n).map((song, i) => songRow(song, i, songs)));

  async function pageView() {
    const page = await music.page(view.id);
    const shelves = page.shelves.map(pageShelf);
    if (page.kind === "artist")
      return [heroOf({ kind: "Artist", title: page.title, about: C(page.note), art: page.art, banner: page.banner }), listActions(page.songs, saveButton(page.songs, page.title)),
        page.songs.length > 0 && section("Popular", songTable(page.songs)), ...shelves];
    const by = page.artist && h("button", { type: "button", class: "music-link", onclick: () => openArtist(page.artist, page.artistId) }, C(page.artist));
    const table = songTable(page.songs);
    table.classList.toggle("album", page.kind === "album");
    return [heroOf({ kind: page.kind === "album" ? "Album" : "Playlist", title: page.title, about: [by, by && " • ", C(page.note)].filter(Boolean), art: page.art }), listActions(page.songs, saveButton(page.songs, page.title)), table, ...shelves];
  }
  async function listView() {
    if (view.kind === "page") return pageView();
    if (view.kind === "queue") {
      const songs = [...music.snapshot().queue];
      return [h("h1", { class: "music-title" }, C("Queue")), songs.length ? songTable(songs) : note("Nothing is queued. Play something and it shows up here.")];
    }
    if (view.kind === "mix") {
      const { seed } = view;
      const songs = [seed, ...(await music.related(seed))];
      const title = `${seed.artist.split(/, | & /)[0]} Mix`;
      return [heroOf({ kind: "Mix", title, about: C(`Inspired by ${seed.title} • ${count(songs.length)}`), art: seed.art }), listActions(songs, saveButton(songs, title)), songTable(songs)];
    }
    if (view.kind === "genre") {
      const songs = await music.top(view.id);
      return [heroOf({ kind: "Chart", title: view.name, about: C(`Top ${count(songs.length)} right now`) }), listActions(songs, saveButton(songs, `Top ${view.name}`)), songTable(songs)];
    }
    if (view.kind === "service") {
      const { provider, id, name, art } = view;
      const songs = await music.playlistTracks(id, provider);
      return [heroOf({ kind: `${SOURCE_NAMES[provider]} playlist`, title: name, about: C(count(songs.length)), art }), listActions(songs, saveButton(songs, name)), songTable(songs)];
    }
    const list = await musicAccount(`/playlists/${view.id}`);
    const songs = list.tracks;
    const minutes = Math.round(songs.reduce((sum, t) => sum + t.duration, 0) / 60);
    const menu = !list.liked && h("button", { type: "button", class: "music-icon", title: "More", "aria-label": "More", onclick: (e) => openMenu(e, playlistMenu({ id: view.id, name: list.name })) }, svgIcon(ICON.more, 26));
    return [
      heroOf({ kind: "Playlist", title: list.name, about: C(`${account.name} • ${count(songs.length)}${minutes ? `, ${minutes} min` : ""}`), art: songs[0]?.art, liked: list.liked }),
      listActions(songs, menu),
      songs.length ? songTable(songs) : note(list.liked ? "Press the heart on a song and it's kept here." : "It's empty. Search for a song, then use its ••• menu to add it."),
    ];
  }

  async function render() {
    const token = ++run;
    shown = [];
    renderSide();
    $("btn-queue").classList.toggle("on", view.kind === "queue");
    $("btn-back").disabled = !trail.length;
    const box = $("view");
    let parts;
    if (view.kind === "home") parts = home();
    else {
      const slow = setTimeout(() => token === run && box.replaceChildren(skeleton()), 150);
      try {
        parts = await (view.kind === "search" ? searchView() : listView());
      } catch (e) {
        parts = [note(e.message), pill("Try again", render)];
      }
      clearTimeout(slow);
      if (token !== run) return;
    }
    box.replaceChildren(...parts.filter(Boolean));
    markSongs();
  }
  function show(next) {
    view = next;
    $("main").scrollTop = 0;
    $("stage").hidden = true;
    $("search").value = view.kind === "search" ? view.q : "";
    return render();
  }
  function go(next) {
    // Typing on replaces the search it started from.
    if (!(view.kind === "search" && next.kind === "search" && !next.which)) trail.push(view);
    return show(next);
  }
  const search = (q) => go({ kind: "search", q: q.trim() });

  // ---- now playing: the side panel and the full screen player ---------------------------------------
  let asideOn = true;
  function renderNow(s) {
    const t = s.track;
    $("aside").hidden = !t || !asideOn;
    $("btn-aside").classList.toggle("on", !!t && asideOn);
    if (!t) return void ($("stage").hidden = true);
    const next = s.queue.slice(s.index + 1, s.index + 9);
    const upNext = () => next.length > 0 && h("div", { class: "music-next" }, h("div", { class: "music-shelf-head" }, h("h2", {}, C("Up next")), pill("Queue", () => go({ kind: "queue" }))),
      ...next.map((song, i) => h("button", { type: "button", class: "music-playlist", onclick: () => music.playIndex(s.index + 1 + i) }, picture(song.art, "music-art"),
        h("span", { class: "music-row-text" }, h("span", { class: "music-row-title" }, C(song.title)), h("span", { class: "music-row-sub" }, C(song.artist))))));
    const about = () => h("div", { class: "music-about" }, h("div", { class: "music-row-text" }, h("strong", { class: "music-row-title", title: t.title }, C(t.title)), artistLink(t)));
    const heart = h("button", { type: "button", class: "music-icon music-heart", onclick: () => like(t) });
    const words = about();
    words.append(heart);
    $("aside").replaceChildren(...[picture(t.art, "music-cover"), words, upNext()].filter(Boolean));
    $("stage").replaceChildren(...[
      t.art && h("img", { class: "music-stage-back", src: artSrc(t.art), alt: "" }),
      h("button", { type: "button", class: "music-icon music-stage-close", title: "Close", "aria-label": "Close", onclick: () => ($("stage").hidden = true) }, svgIcon(ICON.close, 24)),
      h("div", { class: "music-stage-main" }, picture(t.art, "music-cover"), about()), upNext()].filter(Boolean));
    document.body.style.removeProperty("--tint");
    tint(document.body, t.art);
  }

  // ---- player bar ---------------------------------------------------------------------------------
  let seeking = false, lastSongs = "", lastVolume = 0.8;
  function renderPlayer(s) {
    const t = s.track;
    label($("btn-play"), s.playing ? ICON.pause : ICON.play, s.playing ? "Pause" : "Play", 24);
    $("btn-play").classList.toggle("loading", s.loading);
    $("btn-shuffle").classList.toggle("on", s.shuffle);
    $("btn-shuffle").setAttribute("aria-pressed", String(s.shuffle));
    $("btn-repeat").classList.toggle("on", s.repeat !== "off");
    label($("btn-repeat"), s.repeat === "one" ? ICON.repeatOne : ICON.repeat, { off: "Repeat: off", all: "Repeat: all", one: "Repeat: one song" }[s.repeat]);
    label($("btn-mute"), s.volume ? ICON.volume : ICON.muted, s.volume ? "Mute" : "Unmute");
    $("now-title").textContent = C(t?.title ?? "Nothing playing");
    const via = t && s.backend === "audio" && t.provider !== music.audioTrack?.provider ? ` · via ${SOURCE_NAMES[music.audioTrack?.provider] ?? ""}` : "";
    $("now-artist").textContent = C(s.error || (t ? t.artist + via : ""));
    $("now-artist").classList.toggle("error", !!s.error);
    $("btn-stage").hidden = !t?.art;
    if (t?.art && $("now-art").getAttribute("src") !== artSrc(t.art)) $("now-art").src = artSrc(t.art);
    if (!seeking) {
      setRange($("seek"), Math.round(s.position), Math.max(1, Math.round(s.duration)));
      $("time-pos").textContent = C(fmtTime(s.position));
    }
    $("time-dur").textContent = C(fmtTime(s.duration));
    setRange($("volume"), s.volume);
    // The lists only change with the song or the queue, not on every position tick.
    const songs = `${s.index}|${t && songKey(t)}|${s.playing}|${s.queue.length}|${s.shuffle}`;
    if (songs === lastSongs) return;
    lastSongs = songs;
    renderNow(s);
    const same = shown.length === s.queue.length && shown.every((song, i) => song === s.queue[i]);
    if (view.kind === "queue" && !same) render();
    else markSongs();
  }

  for (const [id, icon] of [["btn-prev", ICON.prev], ["btn-next", ICON.next], ["btn-shuffle", ICON.shuffle], ["btn-queue", ICON.queue], ["btn-aside", ICON.panel], ["btn-back", ICON.back], ["new-playlist", ICON.add], ["services", ICON.link], ["search-icon", ICON.search]]) $(id).replaceChildren(svgIcon(icon, 20));
  $("nav-home").firstElementChild.append(svgIcon(ICON.home, 22));
  $("nav-search").firstElementChild.append(svgIcon(ICON.search, 22));
  $("main").addEventListener("scroll", () => $("main").classList.toggle("scrolled", $("main").scrollTop > 30), { passive: true });
  $("btn-back").addEventListener("click", () => trail.length && show(trail.pop()));
  $("btn-aside").addEventListener("click", () => {
    asideOn = !asideOn;
    renderNow(music.snapshot());
    markSongs();
  });
  $("btn-stage").addEventListener("click", () => ($("stage").hidden = !$("stage").hidden));
  $("nav-home").addEventListener("click", () => go({ kind: "home" }));
  $("nav-search").addEventListener("click", () => (go({ kind: "search", q: "" }), $("search").focus()));
  $("new-playlist").addEventListener("click", () => newPlaylist());
  $("services").addEventListener("click", servicesMenu);
  let typing;
  $("search").addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(() => search($("search").value), 450);
  });
  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    clearTimeout(typing);
    search($("search").value);
  });
  $("btn-play").addEventListener("click", () => music.toggle());
  $("btn-prev").addEventListener("click", () => music.prev());
  $("btn-next").addEventListener("click", () => music.next());
  $("btn-shuffle").addEventListener("click", () => music.setShuffle(!music.snapshot().shuffle));
  $("btn-repeat").addEventListener("click", () => music.setRepeat({ off: "all", all: "one", one: "off" }[music.snapshot().repeat]));
  $("btn-like").addEventListener("click", () => like(music.snapshot().track));
  $("btn-queue").addEventListener("click", () => (view.kind === "queue" && trail.length ? show(trail.pop()) : go({ kind: "queue" })));
  $("btn-mute").addEventListener("click", () => {
    const { volume } = music.snapshot();
    if (volume) lastVolume = volume;
    music.setVolume(volume ? 0 : lastVolume);
  });
  $("volume").addEventListener("input", () => music.setVolume(Number($("volume").value)));
  $("seek").addEventListener("input", () => {
    seeking = true;
    setRange($("seek"), Number($("seek").value), Number($("seek").max));
    $("time-pos").textContent = C(fmtTime($("seek").value));
  });
  $("seek").addEventListener("change", () => {
    seeking = false;
    music.seek(Number($("seek").value));
  });
  addEventListener("pointerdown", () => ui?.hideMenu());
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") $("stage").hidden = true;
    if (e.code === "Space" && !/^(INPUT|BUTTON)$/.test(document.activeElement?.tagName)) {
      e.preventDefault();
      music.toggle();
    }
  });
  // Back from signing in or out in another tab.
  addEventListener("focus", async () => {
    const before = account.signedIn && account.name;
    const now = await getAccount({ fresh: true });
    if ((now.signedIn && now.name) === before) return;
    account = now;
    await loadLibrary().catch((e) => toast(e.message));
    go({ kind: "home" });
  });

  addEventListener("pagehide", music.subscribe(renderPlayer));
  await loadLibrary().catch((e) => toast(e.message));
  render();
  loadConnected();
}
