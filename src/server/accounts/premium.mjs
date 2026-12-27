// What Shadow Premium is sold with: shadow://premium, the locked pages and the reminders all read this
// (GET /v1/api/account/premium), and it only lists what an admin's rules really give Premium and not
// everyone, on a server where that feature is on.
import { AI_MODELS, AI_TIERS } from "../ai.mjs";

const { free, premium } = AI_TIERS;
const best = Object.keys(AI_MODELS).filter((m) => AI_MODELS[m].tier === "premium").length;

// key: the feature in permissions.mjs. on: whether this server has it. page: where it lives.
const PITCHES = [
  { key: "desktop", icon: "desktop", title: "Desktops", text: "Your own PC in a Shadow tab. Play and work on it from anywhere.", page: "desktops", on: (env, { desktops }) => desktops },
  { key: "noAds", icon: "noads", title: "No ads", text: "No banners, no pop-ups, no video ads. On every mirror.", on: () => true },
  { key: "aiPremium", icon: "ai", title: "The best of Shadow AI", page: "ai",
    text: `${premium.perDay} messages a day instead of ${free.perDay}, ${premium.uploads && !free.uploads ? "file uploads, " : ""}and ${best > 1 ? "the smartest models" : "the smartest model"}.`,
    on: (env) => !!env.WAVEAI_KEYS },
  { key: "cloudPriority", icon: "fast", title: "Skip the line", text: "Cloud games start right away, however many people are waiting.", page: "books",
    on: (env) => !!(env.ASTRA_SECRET_KEY || env.SHADOW_ASTRA_KEY) && env.SHADOW_ASTRA !== "off" },
];

// What the Discord role itself comes with (#perks-donation), whatever this server has switched on.
const WITH_THE_ROLE = [
  { key: "links", icon: "link", title: "20 unblocked links", text: "Plus the links only Premium gets, and full access to the automatic link creator." },
  { key: "support", icon: "chat", title: "First in line for help", text: "Top priority, support by direct message, and previews of what's coming." },
];

/** Besides Discord. The team adds the role by hand for these. */
const OTHER_WAYS = [
  { name: "Buy Me a Coffee", url: "https://www.buymeacoffee.com/shadowproxy" },
  { name: "Cash App", url: "https://cash.app/$peakproxies" },
];

/**
 * `extra`: pitches of the private add-on, which come first. `evaluate(groups)`: permissions.mjs.
 * `premiumRoles`: the Discord roles that are Premium.
 */
export function premiumOffer({ env, desktops, extra = [], evaluate, premiumRoles }) {
  const url = env.SHADOW_PREMIUM_URL || "https://discord.gg/goshadow";
  if (!/^https:\/\//.test(url)) throw Error("SHADOW_PREMIUM_URL must be an https:// address");
  const price = env.SHADOW_PREMIUM_PRICE || null; // shown as it is, e.g. "$4.99 a month"
  const offered = [...extra, ...PITCHES.filter((p) => p.on(env, { desktops }))];
  /** `mine`: this visitor's permissions, or null when signed out. `role`: whether they have a Premium role. */
  return function offer(mine, role = false) {
    const everyone = evaluate(new Set(["public"]));
    const members = evaluate(new Set(["public", ...premiumRoles]));
    const perks = offered.filter(({ key }) => members[key] && !everyone[key])
      .map(({ key, icon, title, text, page }) => ({ key, icon, title, text, page, have: !!mine?.[key] }));
    perks.push(...WITH_THE_ROLE.map((perk) => ({ ...perk, have: role })));
    return { url, others: OTHER_WAYS, price, perks, owned: perks.every((p) => p.have) };
  };
}
