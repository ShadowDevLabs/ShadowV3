import assert from "node:assert/strict";
import test from "node:test";
import { premiumOffer } from "../src/server/accounts/premium.mjs";

const PREMIUM = "9";
const evaluate = (groups) => ({ noAds: groups.has(PREMIUM), aiPremium: groups.has(PREMIUM), cloudPriority: true });
const offer = premiumOffer({ env: { WAVEAI_KEYS: "x", SHADOW_ASTRA_KEY: "x" }, desktops: false, evaluate, premiumRoles: [PREMIUM] });
const ai = (mine) => offer(mine).perks.find((p) => p.key === "aiPremium");

test("only what Premium has and everyone doesn't is sold", () => {
  assert.deepEqual(offer(null).perks.map((p) => p.key), ["noAds", "aiPremium"]);
});

test("the AI pitch starts from the plan someone already has", () => {
  assert.deepEqual(ai(null).amounts, { free: 10, premium: 70 });
  assert.equal(ai({ aiBoost: true }).amounts.free, 20);
  assert.match(ai({ aiBoost: true, aiPlus: true }).text, /70 messages a day instead of 40 and/);
});
