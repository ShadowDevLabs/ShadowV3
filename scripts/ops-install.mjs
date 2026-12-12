// Runs on `npm install` (postinstall) and `npm run ops`: pulls shadow-ops' private pieces (the decoy,
// its hidden study text, the DOM cover and the page pass gate) into src/server/ops/ by running
// shadow-ops' own install-shadow.mjs. shadow-ops is looked for at, in order:
//   $SHADOW_OPS_DIR, ../shadow-ops (next to this checkout), /usr/local/lib/shadow-ops
// Not found: a warning, and Shadow runs without the decoy (public checkouts, forks, CI). Found but its
// installer fails: npm install fails, so a deploy never quietly loses the decoy.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const installed = join(root, "src/server/ops/ops.json");
const candidates = [process.env.SHADOW_OPS_DIR, join(root, "..", "shadow-ops"), "/usr/local/lib/shadow-ops"].filter(Boolean).map((p) => resolve(p));
const ops = candidates.find((dir) => existsSync(join(dir, "install-shadow.mjs")));
const production = process.env.NODE_ENV === "production";

if (!ops) {
  if (process.env.SHADOW_OPS_DIR) {
    console.error(`[shadow-ops] SHADOW_OPS_DIR=${process.env.SHADOW_OPS_DIR} has no install-shadow.mjs`);
    process.exit(1);
  }
  const yellow = (s) => (process.stderr.isTTY ? `\x1b[33m${s}\x1b[0m` : s);
  if (existsSync(installed)) {
    const { commit, installedAt } = JSON.parse(readFileSync(installed, "utf8"));
    console.warn(yellow(`[shadow-ops] not found (looked in ${candidates.join(", ")}); keeping the copy installed ${installedAt} (shadow-ops ${commit})`));
  } else {
    console.warn(yellow(`[shadow-ops] ${production ? "WARNING: " : ""}not found (looked in ${candidates.join(", ")}). ` +
      "Shadow will serve its pages without the decoy, study text or page pass. " +
      "Clone ShadowDevLabs/shadow-ops next to this checkout (or set SHADOW_OPS_DIR) and run npm run ops."));
  }
  process.exit(0);
}

const run = spawnSync(process.execPath, [join(ops, "install-shadow.mjs"), root], { stdio: "inherit" });
if (run.status !== 0) {
  console.error(`[shadow-ops] ${join(ops, "install-shadow.mjs")} failed (exit ${run.status ?? run.signal})`);
  process.exit(1);
}
