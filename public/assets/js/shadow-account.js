// The signed-in Shadow account, for the shell's own pages (home, settings, games, prompts).
// Accounts live on a central login site; this mirror only knows the member through its session
// cookie, via /v1/api/account/me. Everything here degrades to "accounts off" when the mirror has
// no account service or it can't be reached.

const API = "/v1/api/account";
let enabled = null;
let me = null;

/** {enabled, signedIn, name, topGame, topGames, gameTotals, favorites, …}. Cached per page. */
export async function getAccount({ fresh = false } = {}) {
  if (!fresh && me) return me;
  enabled ??= fetch(API + "/enabled", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : { enabled: false }))
    .then((c) => !!c.enabled)
    .catch(() => false);
  if (!(await enabled)) return (me = { enabled: false, signedIn: false });
  me = await fetch(API + "/me", { cache: "no-store", credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : { signedIn: false }))
    .then((a) => ({ enabled: true, ...a }))
    .catch(() => ({ enabled: true, signedIn: false }));
  return me;
}

/** Opens the account page: in a Shadow tab when inside the shell, else in this window. */
export function openAccount() {
  try {
    const tabs = window.top?.tabs;
    if (tabs) return tabs.createTab("shadow://login");
  } catch {}
  location.href = API + "/start";
}

const post = (path, body) =>
  fetch(API + path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** A game was opened (seconds 0) or played for `seconds` more. Silent when signed out. */
export function reportPlay(game, label, seconds = 0) {
  return post("/games/played", { game, label, seconds }).catch(() => {});
}

export async function accountFavorites() {
  const r = await fetch(API + "/games/favorites", { cache: "no-store", credentials: "same-origin" }).catch(() => null);
  return r?.ok ? (await r.json()).favorites : null;
}

export async function setAccountFavorite(game, label, on) {
  const r = await post("/games/favorites", { game, label, on }).catch(() => null);
  return r?.ok ? (await r.json()).favorites : null;
}

export async function mergeAccountFavorites(list) {
  const r = await post("/games/favorites", { merge: list }).catch(() => null);
  return r?.ok ? (await r.json()).favorites : null;
}

/** The member's playlists, Liked Songs and suggestions' seeds (accounts/music.mjs). Throws with a message to show. */
export async function musicAccount(path, body) {
  const r = await (body ? post("/music" + path, body) : fetch(API + "/music" + path, { cache: "no-store", credentials: "same-origin" })).catch(() => null);
  const data = await r?.json().catch(() => null);
  if (!r?.ok) throw new Error(r?.status === 401 ? "Sign in to your Shadow account first." : data?.error ?? "Couldn't reach your playlists. Try again in a moment.");
  return data;
}

/** A song was listened to. Silent when signed out. */
export const reportSong = (song) => post("/music/played", { song }).catch(() => {});

export const playtime = (seconds = 0) => {
  const m = Math.round(seconds / 60);
  if (m < 1) return "under a minute";
  return m < 60 ? m + " min" : (m / 60).toFixed(m < 600 ? 1 : 0).replace(/\.0$/, "") + " hr";
};
