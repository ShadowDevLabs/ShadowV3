// shadow://premium, and what a Premium page shows to someone without it (body data-perk): what they
// came for, how to get it, and what they have now next to what they'd have.
import { getPremium } from "/assets/js/premium.js";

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
const pay = (cls, label, url) => Object.assign(make("a", cls, label), { href: url, target: "_blank", rel: "noopener" });

function comparison(perks, first) {
  const cell = (tag, scope, text) => Object.assign(make(tag, null, text), scope ? { scope } : {});
  const rows = first ? [first, ...perks.filter((p) => p !== first)] : perks;
  return make(
    "table", null,
    make("thead", null, make("tr", null, cell("td", null, ""), cell("th", "col", "Free"), cell("th", "col", "Premium"))),
    make("tbody", null, ...rows.map((p) => make("tr", null, cell("th", "row", p.title), cell("td", null, p.free), cell("td", null, p.premium)))),
  );
}

let shown = "";
async function render(fresh = false) {
  const offer = await getPremium({ fresh });
  let wanted = document.body.dataset.perk;
  try {
    wanted ??= window.top.shadowPremiumFocus ?? undefined;
  } catch {}
  const key = JSON.stringify([offer, wanted]);
  if (key === shown) return;
  shown = key;

  if (!offer.perks.length) return main.replaceChildren(make("h1", null, "Shadow Premium"), make("p", "lead", "Premium isn't available on this mirror right now. Try another one."));
  if (offer.owned)
    return main.replaceChildren(
      make("h1", null, "Shadow Premium"),
      make("p", "lead", "You have Premium. Thanks for keeping Shadow running."),
      make("ul", "yours", ...offer.perks.map((p) => make("li", null, make("div", null, make("strong", null, p.heading), make("p", null, p.text)), p.page ? button("button", "Open", () => go("shadow://" + p.page)) : null))),
    );

  const lead = offer.perks.find((p) => p.key === wanted && !p.have);
  const discord = /(^|\.)discord\.(gg|com)$/.test(new URL(offer.url).hostname);
  const next = !offer.signedIn ? "Sign in" : !offer.linked ? "Link your Discord" : null;
  main.replaceChildren(
    make("h1", null, lead?.heading ?? "Shadow Premium"),
    make("p", "lead", lead ? `${lead.text} It comes with Shadow Premium${offer.price ? `, ${offer.price}` : ""}.` : `Everything Shadow can do${offer.price ? `, for ${offer.price}` : ""}. It also pays for the servers.`),
    make("div", "actions", pay("button primary", discord ? "Get Premium on Discord" : "Get Premium", offer.url), ...offer.others.map((w) => pay("button", w.name, w.url))),
    comparison(offer.perks, lead),
    make("section", null, make("h2", null, "Also yours in our Discord"), make("p", null, offer.discord)),
    make("section", next ? "row" : null,
      make("div", null, make("h2", null, "Turning it on"),
        make("p", null, next ? "Your perks follow your Discord account, so Shadow needs to know which one is yours." : "Your Discord is linked, so your perks turn on by themselves within a few minutes of subscribing."),
        make("p", null, "Paid with Buy Me a Coffee or Cash App? Message us in the Discord and we'll add your role.")),
      next ? button("button", next, () => go("shadow://login")) : null),
  );
}

await render();
// They may be back from Discord, or from linking it. A page that was locked opens once it isn't.
const again = async () => {
  if (document.hidden) return;
  await render(true);
  const perk = document.body.dataset.perk;
  if (perk && (await getPremium()).perks.some((p) => p.key === perk && p.have)) location.reload();
};
document.addEventListener("visibilitychange", again);
window.addEventListener("premium-focus", () => render());
setInterval(again, 30_000);
try {
  parent.updateOmni();
  parent.setTab();
} catch {}
