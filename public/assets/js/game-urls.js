// Games open in a tab as /pages/embed/?url=/books/files/k12learning/…&icon=…&src=books. That's what
// the tab loads, but the address bar, history, bookmarks and saved tabs show shadow://games/<name>
// instead (the game's name as a slug, or its path in the library when two games share a name).
// Typing, reopening or restoring a shadow://games/ address looks the game up in the catalog.

const BASE = "/books/files/k12learning/";
export const GAMES_PREFIX = "shadow://games/";
// Cloud games (Astra, src/server/astra.mjs) open this page, which starts a session and frames the player.
const CLOUD_PAGE = "/pages/cloud/";

export const gameSlug = (label = "") =>
  String(label)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A game's place in the library without the file extension: "gn/33", "arsenic/sky-riders". */
export const pathKey = (url = "") => {
  const cloud = /^\/pages\/cloud\/\?g=(as\d{4})/i.exec(String(url));
  return cloud ? "cloud/" + cloud[1].toLowerCase() : localKey(url);
};
const localKey = (url) =>
  String(url)
    .replace(/^\/books\/files\/k12learning\//, "")
    .replace(/\/index\.html?$/i, "")
    .replace(/\.html?$/i, "")
    .toLowerCase();

/** The embed URL a tab loads for a game. `name`: its shadow://games/ name. */
export function gameEmbedUrl(game, name = gameSlug(game.label) || pathKey(game.url)) {
  const abs = (u) => (!u ? "" : /^(https?:)?\/\//i.test(u) || u.startsWith("/") ? u : BASE + u);
  return `/pages/embed/?url=${encodeURIComponent(abs(game.url))}&icon=${encodeURIComponent(abs(game.imageUrl))}&src=books&name=${encodeURIComponent(name)}`;
}

/** shadow://games/<name> for a game's embed URL, or null for anything else. */
export function gameDisplayUrl(url) {
  if (typeof url !== "string" || !url.startsWith("/") || !url.includes("src=books")) return null;
  let params;
  try {
    params = new URL(url, location.origin).searchParams;
  } catch {
    return null;
  }
  const game = params.get("url") || "";
  if (params.get("src") !== "books" || !(game.startsWith("/books/files/") || game.startsWith(CLOUD_PAGE))) return null;
  return GAMES_PREFIX + (params.get("name") || pathKey(game));
}

let catalog = null;
function games() {
  catalog ??= fetch("/books/data", { cache: "force-cache" })
    .then((r) => new Response(r.body.pipeThrough(new DecompressionStream("deflate-raw"))).json())
    .then((data) => data.games || [])
    .catch((e) => {
      catalog = null;
      throw e;
    });
  return catalog;
}

let cloudCatalog = null;
/** Cloud games in the library's shape. Empty when the server has none (no key, or it's off). */
export function cloudGames() {
  cloudCatalog ??= fetch("/v1/api/play/list")
    .then((r) => (r.ok ? new Response(r.body.pipeThrough(new DecompressionStream("deflate-raw"))).json() : { games: [] }))
    .then((data) =>
      (data.games || []).map((g) => ({ label: g.n, url: `${CLOUD_PAGE}?g=${g.id}`, imageUrl: g.i || "", categories: ["Cloud"], cloud: true })),
    )
    .catch(() => {
      cloudCatalog = null;
      return [];
    });
  return cloudCatalog;
}

/** The embed URL for shadow://games/<name>, or null when no game in the catalog has that name. */
export async function resolveGameUrl(url) {
  if (!url.startsWith(GAMES_PREFIX)) return null;
  let key;
  try {
    key = decodeURIComponent(url.slice(GAMES_PREFIX.length).split(/[?#]/)[0]).replace(/\/+$/, "").toLowerCase();
  } catch {
    return null;
  }
  if (!key) return null;
  const list = await games().catch(() => []);
  const byName = list.find((g) => g?.url && gameSlug(g.label) === key);
  if (byName) return gameEmbedUrl(byName, key);
  const byPath = list.find((g) => g?.url && pathKey(g.url) === key);
  if (byPath) return gameEmbedUrl(byPath, key);
  const cloud = await cloudGames();
  const inCloud = cloud.find((g) => gameSlug(g.label) === key) || cloud.find((g) => pathKey(g.url) === key);
  return inCloud ? gameEmbedUrl(inCloud, key) : null;
}
