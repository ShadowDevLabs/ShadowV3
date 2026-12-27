// shadow://premium: what they came for, how to get it, and a picture of what each perk changes. A page
// someone needs Premium for (body data-perk) only sends its tab here, with that perk first.
import { artOf, tint } from "/assets/js/premium-art.js";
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

/** One perk: its picture, what it is, and a way in for whoever has it. */
function panel(perk, wide) {
  const words = make("div", "words", make("h2", null, perk.heading), make("p", null, perk.text));
  if (perk.have && perk.page) words.append(button("button", "Open", () => go("shadow://" + perk.page)));
  const el = make("li", null, artOf(perk), words);
  if (wide) el.className = "wide";
  return el;
}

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

  if (!offer.perks.length) return main.replaceChildren(make("h1", null, "Shadow Premium"), make("p", "lead", "Premium isn't available on this mirror right now. Try another one."));
  const grid = (perks) => make("ul", "perks", ...perks.map((p, i) => panel(p, i === 0 && perks.length % 2 === 1)));
  if (offer.owned)
    return main.replaceChildren(make("h1", null, "Shadow Premium"), make("p", "lead", "You have Premium. Thanks for keeping Shadow running."), grid(offer.perks));

  lead = offer.perks.find((p) => p.key === wanted && !p.have) ?? null;
  const missing = missingPerks(offer.perks);
  const perks = [...new Set([...(lead ? [lead] : []), ...missing, ...offer.perks])];
  const discord = /(^|\.)discord\.(gg|com)$/.test(new URL(offer.url).hostname);
  const next = !offer.signedIn ? "Sign in" : !offer.linked ? "Link your Discord" : null;
  const buy = pay("button primary", discord ? "Get Premium on Discord" : "Get Premium", offer.url, lead?.key);
  if (lead) tint(buy, lead.key);
  main.replaceChildren(
    make("h1", null, "Shadow Premium"),
    make("p", "lead", lead ? `${lead.title} comes with Premium${offer.price ? `, ${offer.price}` : ""}, along with everything else here.` : `Everything Shadow can do${offer.price ? `, for ${offer.price}` : ""}. It also pays for the servers.`),
    make("div", "actions", buy, ...offer.others.map((w) => pay("button", w.name, w.url, lead?.key))),
    grid(perks),
    make("section", null, make("h2", null, "Also yours in our Discord"), make("p", null, offer.discord)),
    make("section", next ? "row" : null,
      make("div", null, make("h2", null, "Turning it on"),
        make("p", null, next ? "Your perks follow your Discord account, so Shadow needs to know which one is yours." : "Your Discord is linked, so your perks turn on by themselves within a few minutes of subscribing."),
        make("p", null, "Paid with Buy Me a Coffee or Cash App? Message us in the Discord and we'll add your role.")),
      next ? button("button", next, () => go("shadow://login")) : null),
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
