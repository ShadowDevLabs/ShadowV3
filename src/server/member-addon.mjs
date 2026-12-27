// An extra for some members, if installed: shadow-ops' private piece, which `npm run ops` copies to
// ./ops/. Without it there is nothing extra, and nothing here says what it would be.
import { existsSync } from "node:fs";

const file = new URL("./ops/home-relay/server.mjs", import.meta.url);
const addon = existsSync(file) ? await import(file) : null;
export const createAddon = addon?.createAddon ?? null;
/** Perks it adds to the admin panel ({key: label}). They start out with the premium roles. */
export const addonFeatures = addon?.features ?? {};
/** What it adds to the Premium page (accounts/premium.mjs PITCHES). */
export const addonPitches = addon?.pitches ?? [];
