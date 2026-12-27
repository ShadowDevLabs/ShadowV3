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
/** {url, others, price, perks: [{key, title, heading, text, free, premium, page, have}], discord, owned, signedIn, linked}. Nothing to sell: owned. */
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
 * A card that slides in at the corner. `rows`: [name, value] pairs. Resolves to "go", "later" or
 * "closed" (also when `signal` aborts).
 */
export function premiumCard({ heading, text, rows = [], go, signal }) {
  document.querySelector("aside[data-premium]")?.remove();
  return new Promise((resolve) => {
    const el = document.createElement("aside");
    el.className = "premium-card";
    el.dataset.premium = "";
    el.setAttribute("aria-label", heading);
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
    el.append(title, close, body);
    if (rows.length) {
      const list = document.createElement("dl");
      for (const [name, value] of rows) {
        const row = document.createElement("div");
        const dt = document.createElement("dt");
        const dd = document.createElement("dd");
        dt.textContent = name;
        dd.textContent = value;
        row.append(dt, dd);
        list.append(row);
      }
      el.append(list);
    }
    el.append(actions);
    let gone = false;
    const done = (answer) => {
      if (gone) return;
      gone = true;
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
 * One perk at a time, at most every three days: not on someone's first day, not in the first minutes,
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
    const { perks, owned, price } = await getPremium();
    if (owned) return;
    const missing = perks.filter((p) => !p.have);
    const { first, turn = 0 } = stored();
    const perk = missing[turn % missing.length];
    const later = (days) => store({ first, next: Date.now() + days * DAY, turn: turn + 1 });
    if (!later(3)) return;
    const answer = await premiumCard({
      heading: perk.heading,
      text: perk.text,
      rows: [["You have", perk.free], [price ? `Premium, ${price}` : "Premium", perk.premium]],
      go: "See Premium",
    });
    if (answer === "go") {
      later(7);
      openPremium(perk.key);
    } else if (answer === "later") later(14);
  }, 120_000);
}
