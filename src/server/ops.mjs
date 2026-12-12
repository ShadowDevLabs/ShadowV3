// shadow-ops' private Shadow pieces, if installed (scripts/ops-install.mjs copies them to ./ops/ on
// npm install). null otherwise: pages are then served without the decoy, study text or page pass.
import { existsSync, readFileSync } from "node:fs";

const entry = new URL("./ops/decoy/index.mjs", import.meta.url);
export const ops = existsSync(entry) ? await import(entry) : null;
export const opsInfo = ops ? JSON.parse(readFileSync(new URL("./ops/ops.json", import.meta.url), "utf8")) : null;
