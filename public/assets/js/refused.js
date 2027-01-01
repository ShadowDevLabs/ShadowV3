// Sites that turn Shadow's server away because it isn't a home connection. When someone runs into one,
// a card offers what gets around it: a perk with `sites` (accounts/premium.mjs, from the private
// add-on), or its page for someone who has the perk but isn't using it.
import { getPremium, noteInterest, openPremium, premiumCard, quietFor } from "/assets/js/premium.js";
import { isMaskedText, unmaskString } from "/assets/js/textmask.js";

const DAY = 86_400_000;
const KEY = "refused-card"; // {day, shown, quiet}: how many today, and until when "Not now" holds
const PER_DAY = 3;

// What refusals say about themselves. A bare 403 isn't one: that's as often a page nobody may see.
const WORDS =
  /access (?:to this (?:page|site) (?:has been |is )?)?denied|(?:you|ip|address|request|access|network)[^.]{0,40}\bblocked\b|blocked by (?:network )?security|unusual (?:traffic|activity)|pardon our interruption|(?:verify|confirm) (?:that )?you(?:'|\u2019)?(?: a)?re (?:a )?(?:human|not a (?:ro)?bot)|are you a (?:human|robot)|automated (?:queries|requests|access)|(?:vpn|proxy|unblocker)[^.]{0,60}(?:detected|disable|turn off|not (?:allowed|supported))|(?:using|disable|detected)[^.]{0,30}(?:a |your )?(?:vpn|proxy|unblocker)|error 10(?:06|09|10|15|20)\b|too many requests/i;
const LONGEST = 2500; // refusals are short; an article about being blocked isn't

/** Whether a loaded page is a refusal, from its status, title and text. */
export function isRefusal({ status, title = "", text = "" }) {
  if (status === 429) return true;
  if (text.length > LONGEST) return false;
  return WORDS.test(title + "\n" + text);
}

/** The entry of `sites` ({"instagram.com": "Instagram"}) a host belongs to, or undefined. */
export function knownSite(sites, host) {
  for (let name = host; name.includes("."); name = name.slice(name.indexOf(".") + 1)) if (Object.hasOwn(sites, name)) return sites[name];
}

// This window's own getters, never the page's `node.x`: bot checks record reads of their elements and
// fail the visit (textmask.js maskDocument).
const native = (type, key) => Object.getOwnPropertyDescriptor(globalThis[type]?.prototype ?? {}, key)?.get;
const LOCAL_NAME = native("Element", "localName");
const TEXT = native("Node", "textContent");
const INNER_TEXT = native("HTMLElement", "innerText");
const TITLE = native("Document", "title");
const BODY = native("Document", "body");

/** What a page says. With "Hide page text" on, the words are in masked elements, among decoys. */
function wordsOf(doc) {
  const body = BODY.call(doc);
  if (!body) return "";
  const masked = [...Element.prototype.querySelectorAll.call(body, "*")].filter((el) => isMaskedText({ localName: LOCAL_NAME.call(el) }));
  return masked.length ? masked.map((el) => unmaskString(TEXT.call(el))).join("\n") : INNER_TEXT.call(body);
}

export class Refused {
  constructor(tabs) {
    this.tabs = tabs;
    this.statuses = new WeakMap(); // tab -> {url, status} of its own page
    this.asked = new Set(); // hosts, this visit only: nothing about where someone goes is kept
  }

  /** Every document response in a tab; the page's own is the one whose address the tab ends up on. */
  response(tab, url, status) {
    const seen = this.statuses.get(tab) ?? new Map();
    seen.set(url.split("#")[0], status);
    this.statuses.set(tab, seen);
  }

  /** A tab finished loading. */
  loaded(tab) {
    const seen = this.statuses.get(tab);
    this.statuses.delete(tab);
    const host = this.tabs.hostFor(tab);
    if (!host || !/^https?:/.test(tab.url ?? "")) return;
    const status = seen?.get(String(tab.url).split("#")[0]);
    // Bot checks that let people through do it within seconds: only what's still there counts.
    setTimeout(() => this.look(tab, host, status).catch((e) => console.warn("[refused]", e?.message ?? e)), 2500);
  }

  current(tab, host) {
    return this.tabs.tabsArr[this.tabs.activeTabIndex] === tab && this.tabs.hostFor(tab) === host;
  }

  async look(tab, host, status) {
    if (this.asked.has(host) || document.hidden || document.fullscreenElement || !this.current(tab, host)) return;
    if (this.tabs.routes.member?.route()?.live) return; // already leaving from home
    const perk = (await getPremium()).perks.find((p) => p.sites);
    if (!perk) return;
    const known = knownSite(perk.sites, host);
    const name = known ?? host.replace(/^www\./, "");
    let refused = status === 429;
    try {
      const doc = tab.iframe.contentDocument;
      // Shadow's own "Couldn't reach" page (sw.js): the site never answered, so it didn't refuse either.
      if (Document.prototype.querySelector.call(doc, "[data-row] > [data-retry][data-primary]")) return;
      refused = isRefusal({ status, title: TITLE.call(doc), text: wordsOf(doc) });
    } catch {}
    if ((!known && !refused) || !this.allowed() || !this.current(tab, host)) return;

    this.asked.add(host);
    if (!perk.have) noteInterest(perk.key);
    const leaving = new AbortController();
    const watch = setInterval(() => this.current(tab, host) || leaving.abort(), 400);
    const answer = await premiumCard({
      perk,
      place: "blocked-site",
      host,
      heading: refused ? `${name} blocked Shadow's server` : `${name} often blocks Shadow's server`,
      text: perk.have ? `Load it through your computer at home instead. Set up or turn on ${perk.title} and reload the page.`
        : `${perk.title} loads it through your own computer at home, so it sees a normal home connection. It comes with Premium.`,
      go: perk.have ? `Open ${perk.title}` : `See ${perk.title}`,
      signal: leaving.signal,
    });
    clearInterval(watch);
    if (answer === "later") this.quiet(3);
    if (answer !== "go") return;
    if (perk.have) this.tabs.createTab("shadow://" + perk.page);
    else openPremium(perk.key);
  }

  read() {
    try {
      return JSON.parse(localStorage.getItem(KEY)) ?? {};
    } catch {
      return {};
    }
  }
  write(value) {
    try {
      localStorage.setItem(KEY, JSON.stringify(value));
    } catch {}
  }
  /** Counts this card, unless there have been enough. */
  allowed() {
    const day = Math.floor(Date.now() / DAY);
    const at = this.read();
    const shown = at.day === day ? at.shown : 0;
    if (Date.now() < (at.quiet ?? 0) || shown >= PER_DAY) return false;
    this.write({ ...at, day, shown: shown + 1 });
    quietFor(3); // the general reminder waits its turn
    return true;
  }
  quiet(days) {
    this.write({ ...this.read(), quiet: Date.now() + days * DAY });
  }
}
