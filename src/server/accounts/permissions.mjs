// Built-in groups use names. Discord roles always use their stable numeric IDs.
export const features = {
  noAds: "No ads",
  roblox: "Roblox player",
  ai: "Shadow AI",
  video: "Invidious video",
  aiPlus: "Shadow AI Pro (Pro models, higher limits)",
};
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
          : key === "aiPlus"
            ? [] // a perk: nobody until an admin grants it
            : ["public"],
      ),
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
