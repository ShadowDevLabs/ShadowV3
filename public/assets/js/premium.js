// Shadow Premium around the shell: what it has (accounts/premium.mjs decides), opening its page, and an
// occasional reminder. Someone who has all of it never sees any of this.
const REMINDER = "premium-reminder"; // {first, next, turn}
const DAY = 86_400_000;
const NONE = { perks: [], owned: true };

const shell = () => {
  try {
    return window.top?.tabs ? window.top : null;
  } catch {
    return null;
  }
};

let asked = null;
let latest = NONE;
/** {url, price, perks: [{key, icon, title, text, page, have}], owned, signedIn, linked}. Nothing to sell: owned. */
export function getPremium({ fresh = false } = {}) {
  if (fresh) asked = null;
  return (asked ??= fetch("/v1/api/account/premium", { cache: "no-store", credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : NONE))
    .then((p) => (latest = p.perks?.length ? p : NONE))
    .catch(() => ((asked = null), NONE)));
}
/** What the last answer said, for menus that can't wait. */
export const premiumNow = () => latest;

/** Opens shadow://premium, with one perk (its key) first. */
export function openPremium(perk) {
  const top = shell();
  if (!top) return void (location.href = "/premium.html");
  top.shadowPremiumFocus = perk ?? null;
  const open = top.tabs.tabsArr.findIndex((t) => t.url === "shadow://premium");
  if (open < 0) return void top.tabs.createTab("shadow://premium");
  top.tabs.switchTab(open);
  top.tabs.tabsArr[open].iframe?.contentWindow?.dispatchEvent(new Event("premium-focus"));
}

const stored = () => {
  try {
    return JSON.parse(localStorage.getItem(REMINDER)) ?? {};
  } catch {
    return {};
  }
};
const store = (value) => {
  try {
    localStorage.setItem(REMINDER, JSON.stringify(value));
    return true;
  } catch {
    return false; // nowhere to remember it was shown, so it isn't
  }
};

/**
 * One perk at a time, at most every three days: not on someone's first day, not in the first minutes,
 * not over a game, a site or a full-screen page (the home page has its own card), and not the day the ad blocker message was shown.
 */
export function startReminders(tabs, toast) {
  const at = stored();
  if (!at.first) return void store({ first: Date.now(), next: Date.now() + DAY, turn: 0 });
  const timer = setInterval(async () => {
    if (Date.now() < (stored().next ?? 0)) return clearInterval(timer);
    const url = tabs.tabsArr[tabs.activeTabIndex]?.url ?? "";
    if (document.hidden || document.fullscreenElement || tabs.immersive || !/^shadow:\/\/(new|settings|history|downloads|music|credits)\b/.test(url)) return;
    let nudged = 0;
    try {
      nudged = Number(localStorage.getItem("adblock-nudge-at")) || 0;
    } catch {}
    if (Date.now() - nudged < DAY) return;
    clearInterval(timer);
    const { perks, owned, price } = await getPremium();
    if (owned) return;
    const missing = perks.filter((p) => !p.have);
    const { first, turn = 0 } = stored();
    const perk = missing[turn % missing.length];
    const later = (days) => store({ first, next: Date.now() + days * DAY, turn: turn + 1 });
    if (!later(3)) return;
    toast(perk.text, {
      title: `${perk.title}, with Shadow Premium${price ? ` (${price})` : ""}`,
      timeout: 20_000,
      buttons: [
        { label: "See what you get", onclick: () => (later(7), openPremium(perk.key)) },
        { label: "Not now", onclick: () => later(14) },
      ],
    });
  }, 120_000);
}
