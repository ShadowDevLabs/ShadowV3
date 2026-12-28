// What each perk looks like, made of Shadow's own pieces: the sites it opens, the models it adds, the
// games it starts. Shown on shadow://premium, the corner card and Shadow AI (css/premium-art.css).
import { cloudGames } from "/assets/js/game-urls.js";

const TURN = { homeRelay: -55, cloudPriority: -28, desktop: 0, aiPremium: 28, noAds: 55 }; // degrees from the accent
const canTurn = CSS.supports("color", "oklch(from red l c calc(h + 10))");
/** {field, ink} for a perk: a panel in its shade of the theme's accent, and text on it. */
export function lookOf(key) {
  const color = canTurn ? `oklch(from var(--accent) 0.72 min(c, 0.15) calc(h + ${TURN[key] ?? 0}))` : "var(--accent)";
  return { field: `color-mix(in srgb, ${color} 17%, var(--primary))`, ink: `color-mix(in srgb, ${color} 72%, var(--text))` };
}

const picture = (src) => Object.assign(document.createElement("img"), { src, alt: "", decoding: "async" });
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
    put(el, '<div class="art-window"><div class="art-tabs"><i></i><i></i></div><div class="art-page"><b>Shadow</b><i></i></div></div>');
  },
  desktop(el) {
    put(el, '<div class="art-window"><div class="art-tabs"><i></i><i></i></div><div class="art-page art-desktop"><u></u><u></u><u></u><s></s></div></div>');
  },
  cloudPriority(el, _perk, { small }) {
    const at = put(el, '<div class="art-games"></div>');
    void cloudGames().then((games) => {
      const covers = games.filter((g) => g.imageUrl).slice(0, small ? 5 : 8);
      if (covers.length < 4) return void at(".art-games").append(picture("/assets/imgs/icons/shortcuts/games.svg"));
      at(".art-games").append(...covers.map((g) => picture(g.imageUrl)));
    });
  },
};

/** The picture for a perk of accounts/premium.mjs. Decoration: the words beside it say the same. */
export function artOf(perk, options = {}) {
  const { field, ink } = lookOf(perk.key);
  const el = document.createElement("div");
  el.className = "art";
  if (options.small) el.classList.add("small");
  el.setAttribute("aria-hidden", "true");
  el.style.background = field;
  el.style.color = ink;
  SCENES[perk.key]?.(el, perk, options);
  return el;
}
