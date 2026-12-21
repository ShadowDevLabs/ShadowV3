// shadow-ops' private Shadow pieces, if installed (scripts/ops-install.mjs copies them to ./ops/ on
// npm install). Each is null when missing: pages are then served without the decoy, study text or
// page pass, and the extras shadow-ops adds are simply off.
import { existsSync, readFileSync } from "node:fs";

const load = async (path) => {
  const url = new URL(path, import.meta.url);
  return existsSync(url) ? await import(url) : null;
};
export const ops = await load("./ops/decoy/index.mjs");
export const opsRelay = await load("./ops/relay/hosts.mjs");
export const opsSinglefile = await load("./ops/singlefile/routes.mjs");
const info = new URL("./ops/ops.json", import.meta.url);
export const opsInfo = existsSync(info) ? JSON.parse(readFileSync(info, "utf8")) : null;
