// What Shadow Premium is sold with: shadow://premium, the locked pages and the reminders all read this
// (GET /v1/api/account/premium), and it only lists what an admin's rules really give Premium and not
// everyone, on a server where that feature is on.
import { AI_MODELS, AI_TIERS } from "../ai.mjs";

const { free, premium } = AI_TIERS;
const best = Object.keys(AI_MODELS).filter((m) => AI_MODELS[m].tier === "premium").length;

// key: the feature in permissions.mjs. on: whether this server has it. page: where it lives.
// free, premium: one row of the comparison. sites: hosts that refuse servers, which this gets around
// (public/assets/js/refused.js offers it there).
const PITCHES = [
  { key: "desktop", title: "Desktops", text: "Open your own PC in a Shadow tab and play or work on it from anywhere.", free: "Not included", premium: "Included", page: "desktops", on: (env, { desktops }) => desktops },
  { key: "noAds", title: "Ads", heading: "Shadow without ads", text: "No banners, pop-ups or video ads, on every mirror.", free: "Shown", premium: "None", on: () => true },
  { key: "aiPremium", title: "Shadow AI", heading: "More Shadow AI", page: "ai",
    text: `Send ${premium.perDay} messages a day instead of ${free.perDay}${premium.uploads && !free.uploads ? ", upload files" : ""} and use ${best > 1 ? "the smartest models" : "the smartest model"}.`,
    free: `${free.perDay} messages a day`, premium: `${premium.perDay} a day${premium.uploads && !free.uploads ? ", with files" : ""}`,
    on: (env) => !!env.WAVEAI_KEYS },
  { key: "cloudPriority", title: "Cloud games", heading: "Skip the line for cloud games", text: "Your game starts right away, however many people are waiting.", free: "Wait in line", premium: "Start right away", page: "books",
    on: (env) => !!(env.ASTRA_SECRET_KEY || env.SHADOW_ASTRA_KEY) && env.SHADOW_ASTRA !== "off" },
];

// What the Discord role itself comes with (#perks-donation), whatever this server has switched on.
const WITH_THE_ROLE = "20 unblocked links, the Premium-only links, full access to the link creator, support by direct message, and previews of what's coming.";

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
      .map(({ on, ...perk }) => ({ heading: perk.title, ...perk, have: !!mine?.[perk.key] }));
    return { url, others: OTHER_WAYS, price, perks, discord: WITH_THE_ROLE, owned: role && perks.every((p) => p.have) };
  };
}
