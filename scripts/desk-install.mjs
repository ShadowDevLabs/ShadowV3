// Runs on `npm install` (postinstall) and `npm run desk`: puts ShadowDesk's private pieces (the Desktops
// page, its server part and the PC installer) into src/server/desk/ by running shadowdesk's own
// install-shadow.mjs. shadowdesk is looked for at, in order:
//   $SHADOWDESK_DIR, ../shadowdesk (next to this checkout), /usr/local/lib/shadowdesk
// Not found: Desktops is off (public checkouts, forks, CI), or the copy installed before stays. Found but
// its installer fails: npm install fails, so a deploy never quietly loses Desktops.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const installed = join(root, "src/server/desk/desk.json");
const candidates = [process.env.SHADOWDESK_DIR, join(root, "..", "shadowdesk"), "/usr/local/lib/shadowdesk"].filter(Boolean).map((p) => resolve(p));
const desk = candidates.find((dir) => existsSync(join(dir, "install-shadow.mjs")));

if (!desk) {
  if (process.env.SHADOWDESK_DIR) {
    console.error(`[shadowdesk] SHADOWDESK_DIR=${process.env.SHADOWDESK_DIR} has no install-shadow.mjs`);
    process.exit(1);
  }
  if (existsSync(installed)) {
    const { commit, installedAt } = JSON.parse(readFileSync(installed, "utf8"));
    console.warn(`[shadowdesk] not found (looked in ${candidates.join(", ")}); keeping the copy installed ${installedAt} (shadowdesk ${commit})`);
  } else console.log("[shadowdesk] not found: Desktops is off.");
  process.exit(0);
}

const run = spawnSync(process.execPath, [join(desk, "install-shadow.mjs"), root], { stdio: "inherit" });
if (run.status !== 0) {
  console.error(`[shadowdesk] ${join(desk, "install-shadow.mjs")} failed (exit ${run.status ?? run.signal})`);
  process.exit(1);
}
