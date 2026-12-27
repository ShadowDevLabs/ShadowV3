// shadow://premium, and what a Premium page shows to someone without it (body data-perk): the perk they
// came for first, then the rest, and how to get it.
import { getPremium } from "/assets/js/premium.js";

const ICONS = {
  home: '<path d="M3 11.5 12 4l9 7.500M5.5 9.700V20h13V9.7"/><path d="M9 15.200a4.3 4.3 0 0 1 6 0M11 17.300a1.5 1.5 0 0 1 2 0"/>',
  desktop: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.500V20"/>',
  noads: '<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>',
  ai: '<path d="M12 3.5 14 10l6.5 2-6.5 2-2 6.500L10 14l-6.5-2L10 10Z"/>',
  fast: '<path d="M13 3.5 5.5 13.500H12l-1 7 7.5-10H12Z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.700l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.700l1-1"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.100L2 22Z"/>',
  star: '<path d="m12 3.8 2.5 5.3 5.7.7-4.2 4 1.1 5.700L12 16.700l-5.1 2.800L8 13.800l-4.2-4 5.7-.7Z"/>',
  check: '<path d="m5 12.5 4.5 4.500L19 7.5"/>',
};
const main = document.getElementById("premium");
const icon = (name) => {
  const span = document.createElement("span");
  span.className = "icon";
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ICONS.star}</svg>`;
  return span;
};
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

  if (offer.owned) {
    const has = offer.perks.length > 0;
    main.replaceChildren(
      make("header", "hero", make("div", "badge", icon("star")), make("h1", null, has ? "You have Premium" : "Shadow Premium"), make("p", null, has ? "Thanks for keeping Shadow running. Everything here is yours." : "Premium isn't available on this mirror right now.")),
      make("div", "perks", ...offer.perks.map((p) => card(p))),
    );
    return;
  }
  const lead = offer.perks.find((p) => p.key === wanted && !p.have);
  const rest = offer.perks.filter((p) => p !== lead);
  // Paying happens in the browser's own tab, not through the proxy.
  const pay = (cls, label, url) => Object.assign(make("a", cls, label), { href: url, target: "_blank", rel: "noopener" });
  const discord = /(^|\.)discord\.(gg|com)$/.test(new URL(offer.url).hostname);
  main.replaceChildren(
    make(
      "header", "hero",
      make("div", "badge", icon(lead?.icon ?? "star")),
      make("h1", null, lead?.title ?? "Shadow Premium"),
      make("p", null, lead?.text ?? "Everything Shadow can do, and it keeps Shadow running."),
      pay("buy", discord ? "Get Premium on Discord" : "Get Premium", offer.url),
      offer.price ? make("p", "price", offer.price) : null,
      make("div", "ways", make("span", null, "or with"), ...offer.others.map((w) => pay("way", w.name, w.url))),
      offer.signedIn && offer.linked ? null : make("p", "have", "Already have it? ", button("link", offer.signedIn ? "Link your Discord" : "Sign in", () => go("shadow://login"))),
    ),
    ...(lead ? [make("h2", null, "Also with Premium")] : []),
    make("div", "perks", ...rest.map((p) => card(p))),
    make("ol", "steps",
      make("li", null, discord ? "Subscribe in our Discord" : "Get Premium"),
      make("li", offer.signedIn ? "done" : "", "Sign in to Shadow"),
      make("li", offer.linked ? "done" : "", "Link your Discord in My Account"),
    ),
    make("p", "after", "Your perks then turn on within a few minutes, on every mirror. Paid with Buy Me a Coffee or Cash App? Message us in the Discord and we'll add your role."),
  );
}
function card(perk) {
  const open = perk.have && perk.page;
  const el = make(open ? "button" : "div", "perk" + (perk.have ? " have" : ""), icon(perk.icon), make("div", null, make("strong", null, perk.title), make("span", null, perk.text)), perk.have ? icon("check") : null);
  if (open) el.addEventListener("click", () => go("shadow://" + perk.page));
  return el;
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
