// A picture of what each perk changes: free above or beside Premium, drawn to scale where there's a
// number. Its colours come from the theme: the accent, turned a little for each perk, on a dark panel.
// Used by the corner card, shadow://premium, Shadow AI and the home page.
const TURN = { homeRelay: -55, cloudPriority: -28, desktop: 0, aiPremium: 28, noAds: 55 }; // degrees from the accent
const canTurn = CSS.supports("color", "oklch(from red l c calc(h + 10))");
/** {color, field, ink} for a perk: its shade of the accent, the panel behind, and what's drawn on that. */
export function lookOf(key) {
  const color = canTurn ? `oklch(from var(--accent) 0.72 min(c, 0.15) calc(h + ${TURN[key] ?? 0}))` : "var(--accent)";
  return { color, field: `color-mix(in srgb, ${color} 17%, var(--primary))`, ink: `color-mix(in srgb, ${color} 72%, var(--text))` };
}

const word = (x, y, text, more = "") => `<text x="${x}" y="${y}" font-size="13" font-weight="600" fill="currentColor" ${more}>${text}</text>`;
const soft = 'fill="currentColor" opacity=".22"';
const line = 'fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"';

const HEIGHT = 136;
const ART = {
  // One dot is one message. `used`: how many of today's are gone (hollow).
  aiPremium({ amounts = { free: 10, premium: 70 }, used = 0 }) {
    const COLUMNS = 14, STEP = 15;
    const dots = (count, top, gone) =>
      Array.from({ length: count }, (_, i) => {
        const at = `cx="${100 + (i % COLUMNS) * STEP}" cy="${top + Math.floor(i / COLUMNS) * STEP}"`;
        return i < gone ? `<circle ${at} r="4" fill="none" stroke="currentColor" stroke-width="1.5" opacity=".55"/>` : `<circle ${at} r="5" fill="currentColor"/>`;
      }).join("");
    const tall = (count) => Math.ceil(count / COLUMNS) * STEP;
    const second = 24 + tall(amounts.free) + 14;
    return [second + tall(amounts.premium) + 8, word(18, 28, used ? "Today" : "Free") + dots(amounts.free, 24, used) + word(18, second + 4, "Premium") + dots(amounts.premium, second, 0)];
  },
  homeRelay: () => [HEIGHT,
    word(18, 45, "Shadow's server") + `<path ${line} d="M136 41h58M206 34l14 14M220 34l-14 14"/>` +
    word(18, 97, "Your home") + `<path ${line} d="M100 93h126M218 85l9 8-9 8"/>` +
    `<rect x="238" y="22" width="66" height="88" rx="7" ${line}/><path ${line} d="M238 40h66"/><rect x="250" y="52" width="42" height="24" rx="3" fill="currentColor"/><path ${line} d="M251 88h40M251 98h24"/>`],
  noAds: () => {
    const page = (x, inside) => `<rect x="${x}" y="16" width="124" height="82" rx="7" ${line}/><path ${line} d="M${x} 32h124"/>${inside}`;
    const ad = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="currentColor"/>`;
    return [HEIGHT,
      page(24, ad(32, 40, 108, 14) + ad(108, 60, 32, 30) + `<rect x="32" y="60" width="68" height="30" rx="3" ${soft}/>`) + word(86, 119, "Free", 'text-anchor="middle"') +
      page(172, `<rect x="180" y="40" width="108" height="50" rx="3" ${soft}/><path d="M228 55v20l17-10z" fill="currentColor"/>`) + word(234, 119, "Premium", 'text-anchor="middle"')];
  },
  cloudPriority: () => [HEIGHT,
    word(18, 45, "Free") + `<rect x="92" y="26" width="86" height="30" rx="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="5 5"/>` + word(135, 46, "Wait", 'text-anchor="middle"') +
    `<rect x="184" y="25" width="118" height="32" rx="6" ${soft}/>` + word(243, 46, "Play", 'text-anchor="middle"') +
    word(18, 95, "Premium") + `<rect x="92" y="75" width="210" height="32" rx="6" fill="currentColor"/><path d="M190 83v16l14-8z" style="fill:FIELD"/>`],
  desktop: () => [HEIGHT,
    `<rect x="60" y="14" width="200" height="104" rx="9" ${line}/><path ${line} d="M60 34h200"/><rect x="70" y="20" width="44" height="14" rx="4" fill="currentColor"/>` +
    `<rect x="72" y="44" width="176" height="64" rx="4" ${soft}/><rect x="72" y="98" width="176" height="10" rx="2" fill="currentColor"/>` +
    `<rect x="82" y="52" width="12" height="12" rx="3" fill="currentColor"/><rect x="82" y="72" width="12" height="12" rx="3" fill="currentColor"/><rect x="128" y="54" width="78" height="36" rx="4" ${line}/>`],
};

/** The picture for a perk of accounts/premium.mjs. Decoration: the words beside it say the same. */
export function artOf(perk, { used = 0 } = {}) {
  const { field, ink } = lookOf(perk.key);
  const [height, inside] = (ART[perk.key] ?? ART.cloudPriority)({ amounts: perk.amounts, used });
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.style.background = field;
  el.style.color = ink;
  el.innerHTML = `<svg viewBox="0 0 320 ${height}" width="100%" style="display:block;max-width:420px;margin:auto;font-family:inherit;stroke:none">${inside.replaceAll("FIELD", field)}</svg>`;
  return el;
}
