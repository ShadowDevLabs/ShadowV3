// Shadow Premium around the shell: what it has (accounts/premium.mjs decides), opening its page, and an
// occasional reminder. Someone who has all of it never sees any of this.
import { artOf } from "/assets/js/premium-art.js";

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
/** {url, others, price, perks: [{key, title, heading, text, free, premium, amounts, page, have}], discord, owned, signedIn, linked}. Nothing to sell: owned. */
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

/** Counts how often each prompt is seen and used, by perk and place only: never which site or game. */
export function measure(action, perk, place) {
  try {
    (shell() ?? window).gtag?.("event", "premium_" + action, { perk: perk ?? "all", place });
  } catch {}
}

const INTEREST = "premium-interest"; // {perk key: when they last ran into its limit}, on this device only
const interests = () => {
  try {
    return JSON.parse(localStorage.getItem(INTEREST)) ?? {};
  } catch {
    return {};
  }
};
/** They just ran into what this perk lifts, so it's the one worth mentioning later. */
export function noteInterest(key) {
  try {
    localStorage.setItem(INTEREST, JSON.stringify({ ...interests(), [key]: Date.now() }));
  } catch {}
}
/** The missing perks, what they ran into in the last two weeks first. */
export function missingPerks(perks) {
  const at = interests();
  const recent = (p) => (Date.now() - (at[p.key] ?? 0) < 14 * DAY ? at[p.key] : 0);
  return perks.filter((p) => !p.have).sort((a, b) => recent(b) - recent(a));
}
const ranInto = (perk) => Date.now() - (interests()[perk.key] ?? 0) < 14 * DAY;

/**
 * A card that slides in at the corner, in the perk's colour with its picture. Resolves to "go",
 * "later" or "closed" (also when `signal` aborts). `place`: where it was shown, for measure().
 * `host`: the site it's about, for the picture only.
 */
export function premiumCard({ perk, heading = perk.heading, text = perk.text, go, place, host, signal }) {
  document.querySelector("aside[data-premium]")?.remove();
  measure("seen", perk.key, place);
  return new Promise((resolve) => {
    const el = document.createElement("aside");
    el.className = "premium-card";
    el.dataset.premium = "";
    el.setAttribute("aria-label", heading);
    const art = artOf(perk, { small: true, host });
    const title = document.createElement("strong");
    title.textContent = heading;
    const body = document.createElement("p");
    body.textContent = text;
    const close = document.createElement("button");
    close.className = "premium-card-close";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>';
    const actions = document.createElement("div");
    actions.className = "premium-card-actions";
    const yes = document.createElement("button");
    yes.className = "premium-card-go";
    yes.textContent = go;
    const later = document.createElement("button");
    later.textContent = "Not now";
    actions.append(yes, later);
    const words = document.createElement("div");
    words.className = "premium-card-body";
    words.append(title, close, body, actions);
    el.append(art, words);
    let gone = false;
    const done = (answer) => {
      if (gone) return;
      gone = true;
      if (answer !== "closed" || !signal?.aborted) measure(answer, perk.key, place);
      el.classList.add("leaving");
      setTimeout(() => el.remove(), 260);
      resolve(answer);
    };
    yes.addEventListener("click", () => done("go"));
    later.addEventListener("click", () => done("later"));
    close.addEventListener("click", () => done("closed"));
    signal?.addEventListener("abort", () => done("closed"));
    document.body.append(el);
  });
}

/** Puts the next general reminder at least `days` away: something else has just asked. */
export function quietFor(days) {
  const at = stored();
  store({ first: Date.now(), turn: 0, ...at, next: Math.max(at.next ?? 0, Date.now() + days * DAY) });
}

/**
 * One perk at a time, what they last ran into first, at most every three days: not on someone's first day, not in the first minutes,
 * not over a game, a site or a full-screen page (the home page has its own card), and not the day the ad blocker message was shown.
 */
export function startReminders(tabs) {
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
    const { perks, owned } = await getPremium();
    if (owned) return;
    const missing = missingPerks(perks);
    const { first, turn = 0 } = stored();
    // Otherwise they take turns.
    const perk = ranInto(missing[0]) ? missing[0] : missing[turn % missing.length];
    const later = (days) => store({ first, next: Date.now() + days * DAY, turn: turn + 1 });
    if (!later(3)) return;
    const answer = await premiumCard({ perk, go: "See Premium", place: "reminder" });
    if (answer === "go") {
      later(7);
      openPremium(perk.key);
    } else if (answer === "later") later(14);
  }, 120_000);
}
