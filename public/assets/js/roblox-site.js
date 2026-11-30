// roblox.com inside Shadow: its Play buttons start the game in Shadow's player (roblox.js, play()).
//
// On roblox.com, Play opens the desktop app with a roblox-player: link, which can't work here (and
// Scramjet passes custom schemes straight through, so it can't be caught as a request). So the
// click is caught first, on the capture phase, and the game is launched the way shadow://roblox
// launches it: in a Shadow tab, with the desktop-join option if that's on.

// Play buttons as roblox.com has drawn them over the years; the text check covers a redesign.
const PLAY_SELECTOR = [
  '[data-testid="play-button"]',
  '[data-testid*="play-button" i]',
  "#game-details-play-button-container button",
  ".btn-common-play-game-lg",
  ".btn-common-play-game",
  '[class*="play-game" i]',
  '[aria-label="Play" i]',
].join(",");
const PLAY_TEXT = /^\s*play\s*$/i;
const ROBLOX_PAGE = /^https:\/\/(?:[\w-]+\.)*roblox\.com\//i;

/** The place a click on `el` means: a game link it sits in, else the game page it's on. */
export function placeIdFor(el, pageUrl) {
  const link = el.closest?.('a[href*="/games/"]');
  const fromLink = link?.getAttribute("href")?.match(/\/games\/(\d+)/);
  if (fromLink) return fromLink[1];
  return String(pageUrl ?? "").match(/roblox\.com\/(?:[a-z]{2}\/)?games\/(\d+)/i)?.[1] ?? null;
}

/** The Play button a click landed on, or null. */
export function playButtonFor(target) {
  const el = target?.closest?.("button, a, [role='button']");
  if (!el) return null;
  if (el.matches(PLAY_SELECTOR) || el.closest(PLAY_SELECTOR) === el) return el;
  // textContent, not innerText: Shadow's text masking keeps the real text in a hidden holder.
  const label = (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ");
  if (PLAY_TEXT.test(label) || el.querySelector?.(".icon-common-play, .icon-play-game, [class*='icon-play' i]")) return el;
  return null;
}

/**
 * Hooks one document (acts only while it's on roblox.com). `pageUrl()`: its real URL. `play(placeId)`: launches the game.
 * Returns a function that removes the hook.
 */
export function hookRobloxSite(win, { pageUrl, play }) {
  const onClick = (e) => {
    if (e.button !== 0 || e.defaultPrevented) return;
    if (!ROBLOX_PAGE.test(String(pageUrl() ?? ""))) return; // installed on every page; acts on roblox.com
    const button = playButtonFor(e.target);
    if (!button) return;
    const placeId = placeIdFor(button, pageUrl());
    if (!placeId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    play(placeId);
  };
  win.addEventListener("click", onClick, true);
  return () => win.removeEventListener("click", onClick, true);
}

/**
 * A play.roblox.com launch without the id roblox.com puts on it (that page sends you back to the
 * game page without one): the same URL with it, or null when there's nothing to fix.
 */
export async function fixPlayLaunch(url, userId, wasmJoinId) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (u.hostname !== "play.roblox.com" || !/^\/games\/start\/?$/i.test(u.pathname)) return null;
  if (!u.searchParams.get("placeId") || u.searchParams.has("wasmJoinId") || !userId) return null;
  u.searchParams.set("wasmJoinId", await wasmJoinId(userId));
  return u.href;
}
