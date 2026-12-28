// Desktops (shadow://desktops), if installed: ShadowDesk's private pieces, which scripts/desk-install.mjs
// copies to ./desk/ on npm install. Without them the feature is off and nothing points to it.
import { existsSync, readFileSync } from "node:fs";

const server = new URL("./desk/server.mjs", import.meta.url);
const info = new URL("./desk/desk.json", import.meta.url);
export const createDesktops = existsSync(server) ? (await import(server)).createDesktops : null;
export const deskInfo = existsSync(info) ? JSON.parse(readFileSync(info, "utf8")) : null;
