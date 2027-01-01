// Extras for members, if installed: shadow-ops' private pieces, which `npm run ops` copies to ./ops/, each
// with a server.mjs. Without them there is nothing extra, and nothing here says what they would be.
import { existsSync, readdirSync } from "node:fs";

const ops = new URL("./ops/", import.meta.url);
const files = existsSync(ops)
  ? readdirSync(ops).sort().map((name) => new URL(`${name}/server.mjs`, ops)).filter((file) => existsSync(file))
  : [];
const installed = await Promise.all(files.map((file) => import(file)));

/** Perks they add to the admin panel ({key: label}). They start out with the premium roles. */
export const addonFeatures = Object.assign({}, ...installed.map((a) => a.features));

/** Every installed extra that's configured, as one; null when none is. */
export function createAddon(options) {
  const on = installed.map((a) => ({ pitches: a.pitches ?? [], addon: a.createAddon(options) })).filter((a) => a.addon);
  if (!on.length) return null;
  const addons = on.map((a) => a.addon);
  const pages = addons.flatMap((a) => a.pages);
  const each = (name) => (...args) => addons.forEach((a) => a[name]?.(...args));
  return {
    pages,
    /** What they add to the Premium page (accounts/premium.mjs PITCHES). */
    pitches: on.flatMap((a) => a.pitches),
    open: each("open"), routes: each("routes"), mount: each("mount"), close: each("close"),
    upgrade: (...args) => addons.some((a) => a.upgrade?.(...args)),
    /** For /v1/api/account/extras: what this member's shell gets, or null. */
    async extras(uid, req) {
      const theirs = (await Promise.all(addons.map((a) => a.extras?.(uid, req)))).filter(Boolean);
      return theirs.length ? Object.assign({}, ...theirs, { pages }) : null;
    },
  };
}
