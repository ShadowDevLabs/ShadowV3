// Roblox in Shadow: the shell side of shadow://roblox (roblox.html / roblox-page.js).
//
// Everything runs in the user's browser, as the user, through STomp (stomp-engine.js):
// - Signing in happens on Roblox's own login page, in a Shadow tab. The session cookie lands in STomp's
//   cookie jar, in this browser; Shadow's server never sees it (proxied traffic is end-to-end
//   encrypted through Wisp).
// - Account and discovery data come from Roblox's APIs with those cookies, so Roblox answers for that
//   account (personalised, with the account's own age and content settings).
// - Playing opens Roblox's official web player (play.roblox.com) in a tab. STomp isolates that page
//   (SharedArrayBuffer) and carries its WebTransport.
//
// Places Roblox hasn't enabled for web play say so on Roblox's own page, unless the user turned on
// desktop join (roblox-risk.js; src/client/roblox-join.js).

import { directFetch } from "/assets/js/direct-cdn.js";
import { playerTuning, playerUrl, graphicsCard, weakHere, webGpuWorks } from "/assets/js/roblox-player.js";
import { toast } from "/assets/js/ui.js";

const API_TIMEOUT = 15_000;
const CACHE_MS = 5 * 60_000;
// placeId -> time Roblox last refused it for web. Kept for a week in this browser, so the next launch
// with desktop join on doesn't wait for the same refusal first.
const PLACES_KEY = "shadow-desktop-places";
const PLACES_KEEP = 7 * 24 * 60 * 60_000;
// The launcher's games as last shown, drawn at once next time; the pictures' addresses; games played and saved here.
const SORTS_KEY = "shadow-roblox-games";
const ICONS_KEY = "shadow-roblox-icons-256";
const RECENT_KEY = "shadow-roblox-recent";
const SAVED_KEY = "shadow-roblox-saved";

const stored = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const store = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

export class RobloxBridge {
  constructor(tabs) {
    this.tabs = tabs;
    this.cache = new Map(); // url -> {at, data}
  }

  // ---- places Roblox refused for web

  #places() {
    try {
      return Object.entries(JSON.parse(localStorage.getItem(PLACES_KEY) || "{}")).filter(([, at]) => Date.now() - at < PLACES_KEEP);
    } catch {
      return [];
    }
  }
  refusedPlaces() {
    return this.#places().map(([place]) => place);
  }
  rememberRefused(place) {
    const kept = this.#places().filter(([id]) => id !== String(place)).slice(-499);
    try {
      localStorage.setItem(PLACES_KEY, JSON.stringify(Object.fromEntries([...kept, [place, Date.now()]])));
    } catch {}
  }

  // ---- Roblox's APIs

  /** `url` through the proxy, with the signed-in account's cookies. */
  async fetch(url, accept) {
    await this.tabs.ensureStomp();
    let timer;
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("Roblox didn't answer in time")), API_TIMEOUT)));
    const headers = [["accept", accept], ["origin", "https://www.roblox.com"], ["referer", "https://www.roblox.com/"]];
    return Promise.race([this.tabs.stomp.fetch(url, headers), late]).finally(() => clearTimeout(timer));
  }

  /**
   * GET `url` as the signed-in user. Resolves with the parsed JSON body (Roblox's error bodies
   * included: callers look at `.errors`).
   */
  async json(url, { fresh = false } = {}) {
    const hit = this.cache.get(url);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
    const res = await this.fetch(url, "application/json");
    const data = await res.json().catch(() => {
      throw new Error("Unexpected answer from Roblox");
    });
    if (!data?.errors) this.cache.set(url, { at: Date.now(), data });
    return data;
  }

  /** The same image through the proxy, for when the browser can't reach Roblox's CDN itself. */
  async image(url) {
    const res = await this.fetch(url, "image/*");
    return res.ok ? URL.createObjectURL(await res.blob()) : "";
  }

  /** {id, name, displayName, avatar} for the account signed in through Shadow, or null. */
  async account({ fresh = false } = {}) {
    const me = await this.json("https://users.roblox.com/v1/users/authenticated", { fresh });
    if (!me?.id) return null;
    let avatar = "";
    try {
      const thumb = await this.json(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${me.id}&size=150x150&format=Webp&isCircular=true`);
      avatar = thumb?.data?.[0]?.imageUrl ?? "";
    } catch {}
    return { id: me.id, name: me.name, displayName: me.displayName, avatar };
  }

  /** Roblox's home-page rows (Top Trending, Up-and-Coming, …) with their experiences. */
  async sorts() {
    const session = this.session();
    const data = await this.json(`https://apis.roblox.com/explore-api/v1/get-sorts?sessionId=${session}&device=computer`);
    const sorts = (data?.sorts ?? [])
      .filter((sort) => sort.contentType === "Games" && sort.games?.length)
      .slice(0, 8)
      .map((sort) => ({ id: sort.sortId, title: sort.sortDisplayName, games: sort.games.filter((g) => !g.isSponsored).slice(0, 60).map(game) }));
    if (sorts.length) store(SORTS_KEY, sorts);
    return sorts;
  }
  /** The same rows as the last time they loaded. */
  savedSorts() {
    return stored(SORTS_KEY, []);
  }

  /** Games played from here, newest first. */
  recent() {
    return stored(RECENT_KEY, []);
  }

  /** Games saved from the launcher, newest first. Kept in this browser, not on the Roblox account. */
  saved() {
    return stored(SAVED_KEY, []);
  }
  isSaved(game) {
    return this.saved().some((g) => g.universeId === game.universeId);
  }
  toggleSaved(game) {
    const others = this.saved().filter((g) => g.universeId !== game.universeId);
    store(SAVED_KEY, this.isSaved(game) ? others : [game, ...others].slice(0, 100));
  }

  async search(query) {
    const q = encodeURIComponent(query.trim().slice(0, 100));
    const data = await this.json(`https://apis.roblox.com/search-api/omni-search?searchQuery=${q}&sessionId=${this.session()}&pageType=all`);
    return (data?.searchResults ?? [])
      .filter((group) => group.contentGroupType === "Game")
      .flatMap((group) => group.contents ?? [])
      .filter((g) => !g.isSponsored)
      .map(game);
  }

  /** universeId -> icon URL (Roblox's CDN; pages fall back to image() if it's blocked), 50 per request. */
  async icons(universeIds) {
    this.iconUrls ??= new Map(stored(ICONS_KEY, []));
    const missing = [...new Set(universeIds)].filter((id) => id && !this.iconUrls.has(id));
    const batches = [];
    for (let i = 0; i < missing.length; i += 50) batches.push(missing.slice(i, i + 50));
    await Promise.all(
      batches.map(async (batch) => {
        try {
          const data = await this.json(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${batch.join(",")}&size=256x256&format=Webp&isCircular=false`);
          for (const item of data?.data ?? []) if (item.state === "Completed" && item.imageUrl) this.iconUrls.set(item.targetId, item.imageUrl);
        } catch {}
      }),
    );
    if (missing.length) store(ICONS_KEY, [...this.iconUrls].slice(-600));
    return this.iconUrls;
  }

  /** A game's wide picture, or "". */
  async artwork(universeId) {
    const data = await this.json(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${universeId}&countPerUniverse=1&defaults=true&size=768x432&format=Webp&isCircular=false`).catch(() => null);
    return data?.data?.[0]?.thumbnails?.[0]?.imageUrl ?? "";
  }

  /**
   * Downloads the player's engine (25 MB) ahead of the first game, from Roblox's CDN into the browser's
   * cache, where the player finds it. Once per visit, when idle; not on a metered or slow connection.
   */
  prepareEngine() {
    const line = navigator.connection;
    if (this.preparing || line?.saveData || /2g|3g/.test(line?.effectiveType ?? "")) return;
    this.preparing = true;
    const start = async () => {
      const { clientVersionUpload: version } = await this.json("https://clientsettings.roblox.com/v2/client-version/WebClientApp");
      if (!/^version-[0-9a-f]+$/.test(version ?? "")) return;
      const res = await directFetch(`https://setup.rbxcdn.com/webclient/${version}-RobloxWebClient/WebClient.wasm.br`);
      await res?.body?.pipeTo(new WritableStream()); // read to the end, or the browser doesn't keep it
    };
    const idle = globalThis.requestIdleCallback ?? ((run) => setTimeout(run, 1500));
    idle(() => start().catch(() => {}));
  }

  session() {
    return (this.sessionId ??= crypto.randomUUID());
  }

  /** Roblox's own sign-in page, in a tab. It comes back to shadow://roblox's state on the next check. */
  signIn() {
    this.cache.clear();
    return this.tabs.createTab("https://www.roblox.com/login");
  }

  profile(userId) {
    return this.tabs.createTab(`https://www.roblox.com/users/${Number(userId)}/profile`);
  }

  /** Roblox's own account page (sign out lives there). */
  manageAccount() {
    return this.tabs.createTab("https://www.roblox.com/my/account");
  }

  /** Plays a place in Roblox's web player, in a Shadow tab. `game`: what the launcher knows of it. */
  async play(placeId, game = null) {
    const id = String(placeId).replace(/\D/g, "");
    if (!id) return;
    if (game) store(RECENT_KEY, [game, ...this.recent().filter((g) => g.placeId !== game.placeId)].slice(0, 8));
    const access = await fetch("/v1/api/account/access/roblox", { cache: "no-store" });
    if (access.status === 403) return this.tabs.createTab("shadow://roblox"); // says which role it needs
    // Roblox refused this game for web before: offer desktop join up front instead of letting the
    // player fail first. Declining still launches (the player shows Roblox's error).
    if (!this.tabs.robloxDesktopJoin && this.refusedPlaces().includes(id)) {
      await this.tabs.ensureProxy().catch(() => {}); // what the server can do comes with it
      await this.tabs.offerDesktopJoin(id);
    }
    // The launch id roblox.com adds to this is filled in on the way out (src/client/roblox-join.js).
    const frame = this.tabs.tabsArr[this.tabs.activeTabIndex]?.iframe;
    const dpr = devicePixelRatio || 1;
    const area = (frame?.clientWidth || innerWidth) * (frame?.clientHeight || innerHeight);
    const chosen = this.tabs.robloxRenderer;
    const renderer = chosen !== "auto" ? chosen : (await webGpuWorks()) ? null : "webgl";
    if (graphicsCard().software && !this.warned) {
      this.warned = true;
      toast("Your browser isn't using a graphics card, so games will be very slow. Turn on graphics acceleration in its settings.", { timeout: 9000 });
    }
    const { mode, scale } = this.tabs.graphics;
    return this.tabs.createTab(playerUrl(id, { ratio: scale ? dpr * scale : playerTuning().ratioFor(mode, area, dpr, weakHere()), dpr, renderer }));
  }

  /** "Not now" for everything cached: after signing in or out elsewhere. */
  forget() {
    this.cache.clear();
  }
}

function game(g) {
  return {
    universeId: g.universeId,
    placeId: g.rootPlaceId,
    name: g.name,
    players: g.playerCount ?? null,
    up: g.totalUpVotes ?? 0,
    down: g.totalDownVotes ?? 0,
    maturity: g.ageRecommendationDisplayName || "",
    creator: g.creatorName || "",
  };
}
