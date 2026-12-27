// Built-in groups use names. Discord roles always use their stable numeric IDs.
// The Shadow AI plans start out granted to these roles (change them in the admin panel).
const AI_PLAN_ROLES = {
  aiBoost: ["boost", "1187486054316523621"], // Discord's own booster flag, and the Booster role
  aiPlus: ["1192301226516299797"], // Shadow Plus
  aiPremium: ["1196194973125718066"], // Shadow Premium
};
import { addonFeatures } from "../member-addon.mjs";

export const features = {
  ...addonFeatures,
  noAds: "No ads",
  roblox: "Roblox player",
  ai: "Shadow AI",
  video: "Invidious video",
  // Shadow AI plans (src/server/ai.mjs AI_TIERS); someone with several gets the highest.
  aiBoost: "Shadow AI: Booster plan",
  aiPlus: "Shadow AI: Shadow Plus plan",
  aiPremium: "Shadow AI: Shadow Premium plan",
  cloudPriority: "Cloud games: skip the line",
  desktop: "Desktops: your own PCs in Shadow",
};
// Who skips the cloud-games line at first, besides the premium roles (add Supporter etc. in the admin panel).
const CLOUD_PRIORITY_ROLES = ["boost", ...AI_PLAN_ROLES.aiPlus, ...AI_PLAN_ROLES.aiPremium];
/** The roles that are Shadow Premium: ours, and any set in DISCORD_PREMIUM_ROLE_IDS. */
export const premiumRolesOf = (roles) => [...new Set([...AI_PLAN_ROLES.aiPremium, ...roles])];
export function permissionStore(db, premiumRoles) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS access_rules(feature TEXT PRIMARY KEY, groups TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0)",
    );
    if (
      !db
        .prepare("PRAGMA table_info(users)")
        .all()
        .some((col) => col.name === "roles")
    ) {
      db.exec(
        "ALTER TABLE users ADD COLUMN roles TEXT NOT NULL DEFAULT '[]'; UPDATE users SET checked=0 WHERE discord IS NOT NULL",
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  const seed = db.prepare(
    "INSERT OR IGNORE INTO access_rules(feature,groups) VALUES(?,?)",
  );
  for (const key of Object.keys(features))
    seed.run(
      key,
      JSON.stringify(
        key === "noAds"
          ? ["boost", ...premiumRoles]
          : key === "cloudPriority"
            ? [...new Set([...CLOUD_PRIORITY_ROLES, ...premiumRoles])]
          : key === "desktop" || Object.hasOwn(addonFeatures, key)
            ? [...new Set([...AI_PLAN_ROLES.aiPremium, ...premiumRoles])]
          : Object.hasOwn(AI_PLAN_ROLES, key)
            ? AI_PLAN_ROLES[key]
            : ["public"],
      ),
    );
  // aiPlus was seeded empty before the plans had roles: fill it in if no admin has touched it since.
  db.prepare("UPDATE access_rules SET groups=? WHERE feature='aiPlus' AND groups='[]' AND revision=0").run(
    JSON.stringify(AI_PLAN_ROLES.aiPlus),
  );
  const all = db.prepare("SELECT * FROM access_rules");
  const update = db.prepare(
    "UPDATE access_rules SET groups=?,revision=revision+1 WHERE feature=? AND revision=?",
  );
  const current = () =>
    Object.fromEntries(
      all
        .all()
        .map((r) => [
          r.feature,
          { groups: JSON.parse(r.groups), revision: r.revision },
        ]),
    );
  return {
    current,
    update: (key, groups, rev) =>
      update.run(JSON.stringify(groups), key, rev).changes,
    evaluate(groups) {
      return Object.fromEntries(
        Object.entries(current()).map(([key, rule]) => [
          key,
          rule.groups.some((g) => groups.has(g)),
        ]),
      );
    },
  };
}
