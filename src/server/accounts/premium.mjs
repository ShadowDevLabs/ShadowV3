// What Shadow Premium is sold with: shadow://premium, the locked pages and the reminders all read this
// (GET /v1/api/account/premium), and it only lists what an admin's rules really give Premium and not
// everyone, on a server where that feature is on.
import { AI_MODELS, AI_TIERS } from "../ai.mjs";

const { free, booster, plus, premium } = AI_TIERS;
// Best first.
const models = Object.values(AI_MODELS).filter((m) => m.tier).reverse().map(({ name, logo }) => ({ name, logo }));
const best = Object.keys(AI_MODELS).filter((m) => AI_MODELS[m].tier === "premium").length;

// key: the feature in permissions.mjs. on: whether this server has it. page: where it lives.
// short: the reason to want it, in one line (the home page). free, premium: what each has, in a few words. amounts: the same as numbers. models: what the AI one adds. sites: hosts that refuse servers, which this gets around
// (public/assets/js/refused.js offers it there).
const PITCHES = [
  { key: "desktop", title: "Desktops", short: "Your own PC in a Shadow tab", text: "Open your own PC in a Shadow tab and play or work on it from anywhere.", free: "Not included", premium: "Included", page: "desktops", on: (env, { desktops }) => desktops },
  { key: "noAds", title: "Ads", heading: "Shadow without ads", short: "No ads, on every mirror", text: "No banners, pop-ups or video ads, on every mirror.", free: "Shown", premium: "None", on: () => true },
  { key: "aiPremium", title: "Shadow AI", heading: "More Shadow AI", short: `${premium.perDay} AI messages a day`, page: "ai",
    text: `Send ${premium.perDay} messages a day instead of ${free.perDay}${premium.uploads && !free.uploads ? ", upload files" : ""} and use ${best > 1 ? "the smartest models" : "the smartest model"}.`,
    models, amounts: { free: free.perDay, premium: premium.perDay }, free: `${free.perDay} messages a day`, premium: `${premium.perDay} a day${premium.uploads && !free.uploads ? ", with files" : ""}`,
    on: (env) => !!env.WAVEAI_KEYS },
  { key: "cloudPriority", title: "Cloud games", heading: "Skip the line for cloud games", short: "Cloud games with no wait", text: "Press play and your game starts, with no wait first.", free: "Wait in line", premium: "Start right away", page: "books",
    on: (env) => !!(env.ASTRA_SECRET_KEY || env.SHADOW_ASTRA_KEY) && env.SHADOW_ASTRA !== "off" },
];

// What the Discord role itself comes with (#perks-donation), whatever this server has switched on.
const WITH_THE_ROLE = "20 unblocked links, the Premium-only links, full access to the link creator, support by direct message, and previews of what's coming.";

/** Besides Discord. The team adds the role by hand for these. */
const OTHER_WAYS = [
  { name: "Buy Me a Coffee", url: "https://www.buymeacoffee.com/shadowproxy" },
  { name: "Cash App", url: "https://cash.app/$peakproxies" },
];

/** The AI pitch for someone whose role already has a bigger plan than Free: Booster and Shadow Plus. */
function fromTheirPlan(perk, mine) {
  const plan = mine?.aiPlus ? plus : mine?.aiBoost ? booster : null;
  if (perk.key !== "aiPremium" || !plan) return perk;
  return { ...perk, free: `${plan.perDay} messages a day`, amounts: { ...perk.amounts, free: plan.perDay },
    text: `Send ${premium.perDay} messages a day instead of ${plan.perDay}${plan.uploads ? "" : ", upload files"} and use ${best > 1 ? "the smartest models" : "the smartest model"}.` };
}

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
      .map(({ on, ...perk }) => ({ heading: perk.title, short: perk.title, ...fromTheirPlan(perk, mine), have: !!mine?.[perk.key] }));
    return { url, others: OTHER_WAYS, price, perks, discord: WITH_THE_ROLE, owned: role && perks.every((p) => p.have) };
  };
}
