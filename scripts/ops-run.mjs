// Runs one of shadow-ops' tools from src/server/ops/ (installed by `npm run ops`), passing arguments on.
//   node scripts/ops-run.mjs <part/file.mjs> [args...]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [tool, ...args] = process.argv.slice(2);
const file = fileURLToPath(new URL(`../src/server/ops/${tool ?? ""}`, import.meta.url));
if (!tool || !existsSync(file)) {
  console.error(`This needs shadow-ops: clone ShadowDevLabs/shadow-ops next to this checkout (or set SHADOW_OPS_DIR), then npm run ops.`);
  process.exit(1);
}
const run = spawnSync(process.execPath, [file, ...args], { stdio: "inherit" });
process.exit(run.status ?? 1);
