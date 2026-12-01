import { notMadeForWeb } from "/assets/js/roblox-join.js";
// Roblox in Shadow: the shell side of shadow://roblox (roblox.html / roblox-page.js).
//
// Everything runs in the user's browser, as the user:
// - Signing in happens on Roblox's own login page, in a Shadow tab. The session cookie lands in
//   Scramjet's cookie store, in this browser; Shadow's server never sees it (proxied traffic is
//   end-to-end encrypted through Wisp).
// - Account and discovery data come from Roblox's APIs the same way: a hidden proxied frame
//   navigates to the API URL, so the request carries the user's own cookies and Roblox answers
//   for that account (personalised, with the account's own age and content settings).
// - Playing opens Roblox's official web player (play.roblox.com). Its engine downloads straight
//   from Roblox's CDN when the network allows (direct-cdn.js) and its game connection is a real
//   WebTransport session, direct or through Shadow's relay (webtransport-shim.js).
//
// Nothing here changes how Roblox decides who may join what: places Roblox hasn't enabled for web
// play say so on Roblox's own page.

const API_TIMEOUT = 15_000;
const CACHE_MS = 5 * 60_000;

export class RobloxBridge {
  constructor(tabs) {
    this.tabs = tabs;
    this.frame = null; // the hidden Scramjet frame
    this.iframe = null;
    this.queue = Promise.resolve();
    this.cache = new Map(); // url -> {at, data}
  }

  async ensureFrame() {
    await this.tabs.ensureProxy();
    if (this.frame) return;
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;opacity:0;pointer-events:none;border:0";
    document.body.append(iframe);
    this.iframe = iframe;
    // No plugins: no extensions, no Shadow page hooks. It only ever shows JSON.
    this.frame = this.tabs.controller.createFrame(iframe);
  }

  /**
   * GET `url` as the signed-in user. Resolves with the parsed JSON body (Roblox's error bodies
   * included: callers look at `.errors`). One request at a time through the one frame.
   */
  json(url, { fresh = false } = {}) {
    const hit = this.cache.get(url);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.data);
    const run = async () => {
      await this.ensureFrame();
      const data = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.iframe.removeEventListener("load", onload);
          reject(new Error("Roblox didn't answer in time"));
        }, API_TIMEOUT);
        const onload = () => {
          let text = "";
          try {
            const doc = this.iframe.contentDocument;
            text = doc?.body?.innerText ?? doc?.documentElement?.textContent ?? "";
          } catch {}
          clearTimeout(timer);
          this.iframe.removeEventListener("load", onload);
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error("Unexpected answer from Roblox"));
          }
        };
        this.iframe.addEventListener("load", onload);
        this.frame.go(url);
      });
      if (!data?.errors) this.cache.set(url, { at: Date.now(), data });
      return data;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  /** The same image through the proxy, for when the browser can't reach Roblox's CDN itself. */
  image(url) {
    if (!url) return "";
    try {
      return $scramjet.rewriteUrl(url, this.frame?.context ?? this.tabs.tabsArr.find((t) => t.frame)?.frame.context, {
        origin: new URL(location.href),
        base: new URL(location.href),
      });
    } catch {
      return "";
    }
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
    return (data?.sorts ?? [])
      .filter((sort) => sort.contentType === "Games" && sort.games?.length)
      .map((sort) => ({ id: sort.sortId, title: sort.sortDisplayName, games: sort.games.filter((g) => !g.isSponsored).map(game) }));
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
    const out = new Map();
    const ids = [...new Set(universeIds)].filter(Boolean);
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50).join(",");
      try {
        const data = await this.json(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${batch}&size=150x150&format=Webp&isCircular=false`);
        for (const item of data?.data ?? []) if (item.imageUrl) out.set(item.targetId, item.imageUrl);
      } catch {}
    }
    return out;
  }

  session() {
    return (this.sessionId ??= crypto.randomUUID());
  }

  /** Roblox's own sign-in page, in a tab. It comes back to shadow://roblox's state on the next check. */
  signIn() {
    this.cache.clear();
    return this.tabs.createTab("https://www.roblox.com/login");
  }

  /** Roblox's own account page (sign out lives there). */
  manageAccount() {
    return this.tabs.createTab("https://www.roblox.com/my/account");
  }

  /**
   * Plays a place in Roblox's web player, in a Shadow tab. The engine needs SharedArrayBuffer, so
   * the player page gets Document-Isolation-Policy (tabs.js, onProxyResponse), which isolates that
   * one document. Browsers without it get a cross-origin-isolated window of their own instead.
   */
  async play(placeId) {
    const id = String(placeId).replace(/\D/g, "");
    if (!id) return;
    const access = await fetch("/v1/api/account/access/roblox", {cache:"no-store"});
    if (!access.ok) return this.tabs.createTab("shadow://roblox");
    // Roblox refused this game for web before: offer desktop join up front instead of letting the
    // player fail first. Declining still launches (the player shows Roblox's error).
    if (!this.tabs?.robloxDesktopJoin && notMadeForWeb(id)) await this.tabs?.offerDesktopJoin?.(id);
    // Shows in the console which way the join will go (games not made for web need it on).
    console.info(`[desktop join] ${this.tabs?.robloxDesktopJoin ? "on" : "off"} for place ${id}`);
    const params = new URLSearchParams({ placeId: id });
    // play.roblox.com only starts the engine for a launch from roblox.com, which carries this id;
    // without it the page sends you back to the game's page, whose Play button wants the desktop app.
    const me = await this.account().catch(() => null);
    if (me?.id) params.set("wasmJoinId", await wasmJoinId(me.id));
    const url = `https://play.roblox.com/games/start?${params}`;
    if (window.crossOriginIsolated || (await documentIsolation())) return this.tabs.createTab(url);
    const player = window.open(`/?player=roblox&url=${encodeURIComponent(url)}`, "_blank");
    if (!player) return this.tabs.createTab(url); // pop-up blocked: Roblox's page explains what it needs
  }

  /** "Not now" for everything cached: after signing in or out elsewhere. */
  forget() {
    this.cache.clear();
  }
}

/** What roblox.com puts on a web-play launch: "3f" + the first 16 hex of sha256("wasm-hash-v1:<user id>"). */
export async function wasmJoinId(userId) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`wasm-hash-v1:${userId}`));
  return "3f" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

/** Whether this browser honours Document-Isolation-Policy: asks a probe page once. */
let isolation;
function documentIsolation() {
  return (isolation ??= new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    const done = (ok) => {
      removeEventListener("message", onMessage);
      frame.remove();
      resolve(ok);
    };
    const onMessage = (e) => {
      if (e.source === frame.contentWindow && e.data?.isolationProbe) done(e.data.isolated === true);
    };
    addEventListener("message", onMessage);
    setTimeout(() => done(false), 3000);
    frame.src = "/v1/api/isolation-probe";
    document.body.append(frame);
  }));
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
