// shadow://premium: what they came for, how to get it, and a picture of what each perk changes. A page
// someone needs Premium for (body data-perk) only sends its tab here, with that perk first.
import { artOf } from "/assets/js/premium-art.js";
import { getPremium, measure, missingPerks } from "/assets/js/premium.js";

const main = document.getElementById("premium");
const make = (tag, cls, ...children) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...children.filter((c) => c != null));
  return el;
};
const go = (url) => {
  try {
    if (window.top.tabs) return void window.top.tabs.createTab(url);
  } catch {}
  if (/^https:/.test(url)) location.href = url;
};
const button = (cls, label, onclick) => {
  const el = make("button", cls, label);
  el.type = "button";
  el.addEventListener("click", onclick);
  return el;
};
// Paying happens in the browser's own tab, not through the proxy.
function pay(cls, label, url, perk) {
  const a = Object.assign(make("a", cls, label), { href: url, target: "_blank", rel: "noopener" });
  a.addEventListener("click", () => measure("pay", perk, label));
  return a;
}
/** Loads `url` in this page's own tab. */
function here(url) {
  const { tabs } = window.top;
  const i = tabs.tabsArr.findIndex((t) => t.iframe?.contentWindow === window);
  if (i >= 0) tabs.load(url, i);
}

/** A perk as a tile: its picture, with what it is over the foot of it. */
function tile(perk) {
  const words = make("div", "words", make("h2", null, perk.heading), make("p", null, perk.text));
  if (perk.have && perk.page) words.append(button("button", "Open", () => go("shadow://" + perk.page)));
  return make("li", null, artOf(perk), words);
}
/** Shadow AI's tile: the best model it adds by name, and a day's messages as dots, the free ones first. */
function aiTile(perk) {
  const { free, premium } = perk.amounts;
  const [best, ...others] = perk.models;
  const logo = (m) => Object.assign(make("img"), { src: `/assets/imgs/icons/ai/${m.logo}.svg`, alt: "" });
  const dots = make("div", "dots", ...Array.from({ length: premium }, (_, i) => make("i", i < free ? "free" : null)));
  dots.style.setProperty("--per-row", Math.ceil(premium / 2));
  dots.setAttribute("aria-hidden", "true");
  return make("li", "ai",
    make("div", "art",
      best && make("div", "star", logo(best)),
      dots,
      make("p", "key", make("span", null, `${free} a day ${perk.have ? "without it" : "now"}`), make("b", null, `${premium} a day with Premium`))),
    make("div", "words",
      make("h2", null, best?.name ?? perk.heading),
      make("p", null, perk.text),
      others.length ? make("p", "models", ...others.map((m) => make("span", null, logo(m), m.name))) : null,
      perk.have && perk.page ? button("button", "Open", () => go("shadow://" + perk.page)) : null));
}
/** All of them on one screen, the same size, Shadow AI first. */
function grid(perks) {
  const ai = perks.find((p) => p.key === "aiPremium");
  const list = make("ul", "perks", ai && aiTile(ai), ...perks.filter((p) => p !== ai).map(tile));
  list.style.setProperty("--columns", perks.length === 4 ? 2 : Math.min(perks.length, 3));
  return list;
}
/** The top of the page: the name, a line about it, and what to do. */
const hero = (line, ...actions) =>
  make("header", null, make("div", null, make("h1", null, "Shadow Premium"), make("p", "lead", line)), actions.length ? make("div", "actions", ...actions) : null);

let shown = "";
let lead = null; // what they came for
async function render(fresh = false) {
  const offer = await getPremium({ fresh });
  let wanted;
  try {
    wanted = window.top.shadowPremiumFocus ?? undefined;
  } catch {}
  const key = JSON.stringify([offer, wanted]);
  if (key === shown) return;
  shown = key;

  if (!offer.perks.length) return main.replaceChildren(hero("Premium isn't available on this mirror right now. Try another one."));
  if (offer.owned)
    return main.replaceChildren(hero("You have Premium. Thanks for keeping Shadow running."), grid(offer.perks));

  lead = offer.perks.find((p) => p.key === wanted && !p.have) ?? null;
  const missing = missingPerks(offer.perks);
  const perks = [...new Set([...(lead ? [lead] : []), ...missing, ...offer.perks])];
  const discord = /(^|\.)discord\.(gg|com)$/.test(new URL(offer.url).hostname);
  const next = !offer.signedIn ? "Sign in" : !offer.linked ? "Link your Discord" : null;
  const buy = pay("button primary", discord ? "Get Premium on Discord" : "Get Premium", offer.url, lead?.key);
  main.replaceChildren(
    hero(
      lead ? `${lead.heading} comes with Premium${offer.price ? `, ${offer.price}` : ""}, along with everything else here.` : `Everything Shadow can do${offer.price ? `, for ${offer.price}` : ""}. It also pays for the servers.`,
      buy, ...offer.others.map((w) => pay("button", w.name, w.url, lead?.key)),
    ),
    grid(perks),
    make("footer", null,
      make("section", null, make("div", null, make("h2", null, "Also yours in our Discord"), make("p", null, offer.discord)),
        discord ? pay("button", "Go to Discord", offer.url, lead?.key) : null),
      make("section", null, make("div", null, make("h2", null, "Turning it on"),
        make("p", null, next ? "Perks follow your Discord account. " : "Your Discord is linked, so perks turn on by themselves within a few minutes. ", "Paid with Buy Me a Coffee or Cash App? Message us there and we'll add your role.")),
        next ? button("button", next, () => go("shadow://login")) : null)),
  );
}

const locked = document.body.dataset.perk;
let moved = false;
if (locked)
  try {
    window.top.shadowPremiumFocus = locked;
    here("shadow://premium");
    moved = true;
  } catch {} // opened outside Shadow's tabs: the page itself does
if (!moved) {
  await render();
  measure("page", lead?.key, "premium");
  // They may be back from Discord, or from linking it. Once they have what they came for, it opens.
  const again = async () => {
    if (document.hidden) return;
    const came = lead;
    await render(true);
    if (!came?.page || !(await getPremium()).perks.some((p) => p.key === came.key && p.have)) return;
    lead = null;
    window.top.shadowPremiumFocus = null;
    await window.top.tabs.loadExtras?.().catch(() => {});
    here("shadow://" + came.page);
  };
  document.addEventListener("visibilitychange", again);
  window.addEventListener("premium-focus", () => render());
  setInterval(again, 30_000);
  try {
    parent.updateOmni();
    parent.setTab();
  } catch {}
}
