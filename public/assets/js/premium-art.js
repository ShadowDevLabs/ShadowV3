// What each perk looks like, made of Shadow's own pieces: the sites it opens, the models it adds.
// Shown on shadow://premium, the corner card and Shadow AI (css/premium-art.css).

const picture = (src) => Object.assign(document.createElement("img"), { src, alt: "", decoding: "async" });
/** A picture of Shadow itself, in public/assets/imgs/premium/. */
const shot = (name) => Object.assign(picture(`/assets/imgs/premium/${name}.webp`), { className: "art-shot" });
/** A site's icon, or nothing if it has none to give. */
function siteIcon(host) {
  const img = picture(`/v1/api/favicon?host=${encodeURIComponent(host)}&sz=64`);
  img.addEventListener("error", () => img.remove());
  return img;
}
/** `html` is ours; anything that isn't goes in afterwards as text or an image address. */
function put(el, html) {
  el.innerHTML = html;
  return (selector) => el.querySelector(selector);
}

const SCENES = {
  /** Sites that refuse Shadow's server; `host`: the one they're on, first. */
  homeRelay(el, { sites = {} }, { host, small }) {
    // One per brand (HBO Max is Max). A few spare, for icons that don't load: the CSS shows what fits.
    const known = Object.keys(sites).filter((h) => !Object.values(sites).some((name) => sites[h].endsWith(" " + name)));
    const now = host?.replace(/^www\./, "");
    const hosts = [...new Set([...(now ? [now] : []), ...known])].slice(0, small ? 8 : 14);
    const at = put(el, '<div class="art-sites"></div>' + (small ? "" : '<div class="art-bar"><span>Browsing from home</span><i class="art-switch"></i></div>'));
    at(".art-sites").append(...hosts.map(siteIcon));
  },
  aiPremium(el, { amounts, models = [] }, { small }) {
    const at = put(el, '<div class="art-count"><b></b><span>messages a day</span></div><div class="art-models"></div>');
    at("b").textContent = amounts.premium;
    at(".art-models").append(
      ...models.map((m) => {
        const row = document.createElement("span");
        row.append(picture(`/assets/imgs/icons/ai/${m.logo}.svg`), ...(small ? [] : [m.name]));
        return row;
      }),
    );
  },
  noAds(el) {
    el.append(shot("new-tab"));
  },
  desktop(el) {
    el.append(shot("desktops"));
  },
};

/** The picture for a perk of accounts/premium.mjs. Decoration: the words beside it say the same. */
export function artOf(perk, options = {}) {
  const el = document.createElement("div");
  el.className = "art";
  if (options.small) el.classList.add("small");
  el.setAttribute("aria-hidden", "true");
  SCENES[perk.key]?.(el, perk, options);
  return el;
}
