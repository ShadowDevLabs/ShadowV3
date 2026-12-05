// Site data sync: what proxied sites keep on this device, carried between the user's devices next to
// settings sync (sync.js), in a record of its own (see sync.js syncSiteData):
//
//   cookies  Scramjet's cookie jar, through the shell's controller (it stores and shares the jar itself)
//   local    proxied localStorage: this origin's localStorage, keys "<site origin>@<key>"
//   session  proxied sessionStorage, the same way
//   files    proxied OPFS: one top-level folder per site in this origin's OPFS
//
// Each can be switched off in Settings → Sync ("sync-site-<section>"); a section that's off is neither
// read nor written here, and its copy on the server is left as it is for the user's other devices.
//
// Merging is three-way, per item, against what this device last synced (`base`, a fingerprint per item):
// an item this device changed or deleted since then wins, anything else takes the server's copy. So a
// deletion travels like any edit, and items too large to sync never count as deleted elsewhere.

export const SECTIONS = ["cookies", "local", "session", "files"];
export const sectionSetting = (section) => `sync-site-${section}`;

const MAX_VALUE = 64 * 1024; // one storage value or cookie
const MAX_FILE = 256 * 1024; // one OPFS file
const SITE_KEY = /^https?:\/\/[^/@\s]+@/; // Scramjet's proxied storage keys: `${origin}@${key}`

/** A short fingerprint of a JSON-able value (FNV-1a over its JSON, with the length). */
export function fingerprint(value) {
  const text = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

export const fingerprints = (items) => Object.fromEntries(Object.entries(items).map(([key, value]) => [key, fingerprint(value)]));

/** Whether every section in `local` still matches what was last synced (`base`). */
export function unchangedSince(base = {}, local) {
  return Object.entries(local).every(([section, items]) => {
    const was = base[section] ?? {};
    const now = fingerprints(items);
    return Object.keys(now).length === Object.keys(was).length && Object.entries(now).every(([key, print]) => was[key] === print);
  });
}

/** One section's merge: items changed here since `base` win, the rest come from `remote`. */
export function mergeSection(base = {}, local = {}, remote = {}) {
  const result = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const mine = local[key];
    const changedHere = (mine === undefined ? undefined : fingerprint(mine)) !== base[key];
    const value = changedHere ? mine : remote[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * The whole merge. `local` holds only the enabled sections. Returns the record to store (sections that
 * are off keep the server's copy), the new base, and which enabled sections changed here or there.
 */
export function planSync({ base = {}, local, remote = {}, enabled }) {
  const record = { v: 1 };
  const nextBase = {};
  const applyHere = [];
  let push = false;
  for (const section of SECTIONS) {
    const theirs = remote[section] ?? {};
    if (!enabled[section]) {
      if (remote[section]) record[section] = remote[section];
      if (base[section]) nextBase[section] = base[section];
      continue;
    }
    const merged = mergeSection(base[section], local[section], theirs);
    record[section] = merged;
    nextBase[section] = fingerprints(merged);
    if (JSON.stringify(merged) !== JSON.stringify(local[section])) applyHere.push(section);
    if (JSON.stringify(merged) !== JSON.stringify(theirs)) push = true;
  }
  return { record, base: nextBase, applyHere, push };
}

// ------------------------------------------------------------------ reading and writing this device's data

/** This device's data for the enabled sections. `controller`: the shell's Scramjet controller (cookies). */
export async function collect(enabled, controller) {
  const out = {};
  if (enabled.cookies) out.cookies = await readCookies(controller);
  if (enabled.local) out.local = readStorage(localStorage);
  if (enabled.session) out.session = readStorage(sessionStorage);
  if (enabled.files) out.files = await readFiles();
  return out;
}

/** Makes this device's `section` match `after` (`before` is what collect() read). */
export async function apply(section, before = {}, after = {}, controller) {
  if (section === "cookies") return writeCookies(controller, after);
  if (section === "local") return writeStorage(localStorage, before, after);
  if (section === "session") return writeStorage(sessionStorage, before, after);
  if (section === "files") return writeFiles(before, after);
}

function readStorage(storage) {
  const out = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!SITE_KEY.test(key)) continue; // Shadow's own keys stay put
    const value = storage.getItem(key);
    if (value !== null && value.length <= MAX_VALUE) out[key] = value;
  }
  return out;
}

function writeStorage(storage, before, after) {
  for (const key of Object.keys(before)) if (!(key in after)) storage.removeItem(key);
  for (const [key, value] of Object.entries(after)) {
    if (before[key] === value) continue;
    try {
      storage.setItem(key, value);
    } catch {} // over quota: that item waits for the next sync
  }
}

// The jar lives in the Scramjet controller (scramjet-controller's Controller): it keeps it in IndexedDB under
// a name the obfuscation picks, and tells the other tabs' controllers when it changes. So Shadow goes
// through its methods, never its storage. They're internal to the package: re-check after an update.
async function readCookies(controller) {
  await controller.loadSavedCookies(true); // another tab may have newer cookies than this one's copy
  const now = Date.now();
  const out = {};
  for (const [id, cookie] of Object.entries(JSON.parse(controller.cookieJar.dump()))) {
    const expires = typeof cookie?.expires === "string" ? Date.parse(cookie.expires) : cookie?.expires;
    if (typeof expires === "number" && expires < now) continue;
    if (JSON.stringify(cookie).length <= MAX_VALUE) out[id] = cookie;
  }
  return out;
}

async function writeCookies(controller, jar) {
  controller.cookieJar.load(JSON.stringify(jar));
  await controller.persistCookies(); // saves it and updates the other tabs
}

const toB64 = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};

async function readFiles() {
  const out = {};
  if (!navigator.storage?.getDirectory) return out;
  const walk = async (dir, path) => {
    for await (const [name, handle] of dir.entries()) {
      const at = path ? `${path}/${name}` : name;
      if (handle.kind === "directory") await walk(handle, at);
      else if (path) { // top-level entries are the per-site folders; loose files aren't a site's
        const file = await handle.getFile();
        if (file.size <= MAX_FILE) out[at] = toB64(new Uint8Array(await file.arrayBuffer()));
      }
    }
  };
  await walk(await navigator.storage.getDirectory(), "");
  return out;
}

async function writeFiles(before, after) {
  const root = await navigator.storage.getDirectory();
  const folder = async (parts, create) => {
    let dir = root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  };
  for (const path of Object.keys(before)) {
    if (path in after) continue;
    const parts = path.split("/");
    try {
      await (await folder(parts.slice(0, -1), false)).removeEntry(parts.at(-1));
    } catch {}
  }
  for (const [path, data] of Object.entries(after)) {
    if (before[path] === data) continue;
    const parts = path.split("/");
    const writable = await (await (await folder(parts.slice(0, -1), true)).getFileHandle(parts.at(-1), { create: true })).createWritable();
    await writable.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await writable.close();
  }
}
