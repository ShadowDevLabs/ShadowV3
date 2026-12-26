// Cloud sync: settings, bookmarks, shortcuts, workspaces, site settings and the
// list of open tabs, shared between a user's devices.
//
// The account is a sync code made on the first device and typed into the others. PBKDF2 turns it into
// an account id and token for the server, and an AES-GCM key that stays in the browser (src/server/sync.js
// stores one opaque blob per account).
//
// Merging is simple: each device tracks keys it changed since its last sync. Pulls let remote win except
// for those; a stale push gets a 409 and retries after a pull. AI chats merge chat by chat instead.
//
// Signed in to a Shadow account (and no code typed in by hand), the account supplies the code
// (/v1/api/account/sync-code), so every mirror and device signed in to it syncs automatically. Shadow
// keeps that code with the account, so this mode is encrypted at rest but not end-to-end, and it
// leaves out the open-tabs list. A hand-typed code stays end-to-end and takes precedence.
//
// Proxied sites' data (cookies, localStorage, sessionStorage, OPFS files) goes in a second record,
// under its own id, token and key derived from the same code (sync-sitedata.js), gzipped and then
// encrypted the same way. Each part can be switched off per device in Settings → Sync.
import { SettingsManager } from "/assets/js/settings_manager.js";
import { toast } from "/assets/js/ui.js";
import { fitChats, mergeChats } from "/assets/js/sync-merge.js";
import { SECTIONS, sectionSetting, collect, apply, planSync, unchangedSince } from "/assets/js/sync-sitedata.js";

const API = "/v1/api/sync/";
const settings = new SettingsManager();

// Settings that follow the user. Device-specific ones (proxy server, transport,
// wallpaper image, cloaking) and sync's own state stay local.
const SYNCED = [
  "theme", "custom", "theme-css",
  "search-engine", "search-suggestions", "search-suggestions-engine",
  "history", "save-tabs", "bookmarks-bar", "bookmarks-hint-dismissed", "vertical-tabs", "force-dark",
  "downloads-autosave", "mask-text", "history-group-by-site", "reader",
  "bookmarks", "shortcuts", "workspaces", "site-settings",
  "ai-chats",
];
const MAX_VALUE_BYTES = 24 * 1024;
// Bigger allowances for some keys (the server takes 1 MiB in all, encrypted and base64'd).
const VALUE_LIMITS = { "ai-chats": 560 * 1024, bookmarks: 96 * 1024 };
const PUSH_DELAY = 4000;
const TAB_PUSH_INTERVAL = 5 * 60 * 1000;
const PULL_INTERVAL = 5 * 60 * 1000;
// The site data record's encrypted size, under the server's 1 MiB per record (SYNC_MAX_BYTES).
const SITE_MAX_BYTES = 1_000_000;
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no 0/O/1/I/L/U look-alikes

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export function generateCode() {
  const values = crypto.getRandomValues(new Uint8Array(20));
  const chars = [...values].map((v) => ALPHABET[v % ALPHABET.length]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join("")).join("-");
}

export const normalizeCode = (code) => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

async function deriveKeys(code, salt = "shadow-sync-v1") {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(normalizeCode(code)), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 250_000 }, material, 512),
  );
  return {
    id: hex(bits.subarray(0, 16)),
    token: hex(bits.subarray(16, 32)),
    key: await crypto.subtle.importKey("raw", bits.subarray(32, 64), "AES-GCM", false, ["encrypt", "decrypt"]),
  };
}

const gzip = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

/** `value` as base64(iv + AES-GCM ciphertext) of its JSON, gzipped first when `compress`. */
async function encrypt(key, value, compress = false) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  let plain = new TextEncoder().encode(JSON.stringify(value));
  if (compress) plain = await gzip(plain, new CompressionStream("gzip"));
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const out = new Uint8Array(iv.length + body.length);
  out.set(iv);
  out.set(body, iv.length);
  return b64(out);
}

async function decrypt(key, text, compressed = false) {
  const bytes = unb64(text);
  let plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)));
  if (compressed) plain = await gzip(plain, new DecompressionStream("gzip"));
  return JSON.parse(new TextDecoder().decode(plain));
}

class ShadowSync {
  constructor() {
    this.keys = null;
    this.mode = ""; // "code" (typed in), "account" (from the Shadow account), or "" (off)
    this.version = 0;
    this.dirty = new Set();
    this.devices = {};
    this.deviceId = "";
    this.deviceName = "";
    this.lastSync = 0;
    this.lastError = "";
    this.applying = false; // true while writing pulled values, so they aren't marked dirty
    this.listeners = new Set();
    this.ready = this.init();
  }

  get enabled() {
    return !!this.keys;
  }

  async init() {
    const [code, version, dirty, deviceId, deviceName, lastSync] = await Promise.all(
      ["sync-code", "sync-version", "sync-dirty", "sync-device-id", "sync-device-name", "sync-last"].map((key) => settings.get(key)),
    );
    this.deviceId = deviceId || hex(crypto.getRandomValues(new Uint8Array(6)));
    if (!deviceId) settings.set("sync-device-id", this.deviceId);
    this.deviceName = deviceName || guessDeviceName();
    this.version = Number(version) || 0;
    this.lastSync = Number(lastSync) || 0;
    this.dirty = new Set(Array.isArray(dirty) ? dirty : []);

    try {
      new BroadcastChannel("shadow-settings").addEventListener("message", (e) => this.noteChange(e.data?.key));
    } catch {}
    window.addEventListener("online", () => this.enabled && this.sync().catch(() => {}));
    document.addEventListener("visibilitychange", () => {
      // Leaving: send what sites stored here (a sign-in, say) before the user picks up another device.
      if (document.hidden) return void (this.enabled && navigator.onLine && Date.now() - this.lastSync > 30_000 && this.sync().catch(() => {}));
      if (this.mode !== "code") this.checkAccount().catch(() => {});
      else if (Date.now() - this.lastSync > PULL_INTERVAL) this.sync().catch(() => {});
    });
    setInterval(() => {
      if (this.enabled && !document.hidden && navigator.onLine) this.sync({ tabs: true }).catch(() => {});
    }, TAB_PUSH_INTERVAL);

    if (code && crypto.subtle) {
      this.code = code;
      this.mode = "code";
      this.keys = await deriveKeys(code);
      this.sync().catch(() => {});
    } else await this.checkAccount().catch(() => {});
  }

  /**
   * Account sync: on when this mirror has a signed-in Shadow account (and no hand-typed code), off
   * again after signing out (local data stays). Called at start, on refocus, and by the shell when
   * the account changes (window.shadowAccount).
   */
  async checkAccount() {
    if (this.mode === "code" || !crypto.subtle) return;
    let code = "", account = "";
    // Settings → Sync → "Sync with my Shadow account" (on unless switched off).
    if ((await settings.get("sync-with-account")) !== false) {
      try {
        const res = await fetch("/v1/api/account/sync-code", { cache: "no-store" });
        if (res.ok) ({ code, account } = await res.json());
      } catch {
        return; // offline: leave things as they are
      }
    }
    if (!code) {
      if (this.mode === "account") {
        this.keys = null;
        this.mode = "";
        this.code = "";
        this.emit();
      }
      return;
    }
    if (this.mode === "account" && this.code === code) {
      if (Date.now() - this.lastSync > PULL_INTERVAL) this.sync().catch(() => {});
      return;
    }
    const linked = await settings.get("sync-account");
    if (String(linked) !== String(account)) {
      // First time this device syncs with this account: start from the account's copy (keys it
      // doesn't have yet get pushed from here, chats merge).
      this.version = 0;
      this.dirty.clear();
      await Promise.all([settings.set("sync-account", String(account)), settings.set("sync-version", 0), settings.set("sync-dirty", [])]);
    }
    this.code = code;
    this.keys = await deriveKeys(code);
    this.mode = "account";
    await this.sync().catch(() => {});
  }

  onChange(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  emit() {
    for (const callback of this.listeners) {
      try {
        callback();
      } catch {}
    }
  }

  noteChange(key) {
    if (!this.enabled || this.applying || !SYNCED.includes(key)) return;
    this.dirty.add(key);
    settings.set("sync-dirty", [...this.dirty]);
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.sync().catch(() => {}), PUSH_DELAY);
  }

  // ---------------------------------------------------------------- account

  /** Start syncing with a new code (returns it) or join with an existing one. */
  async connect(code) {
    if (!crypto.subtle) throw new Error("Sync needs a secure (https) page.");
    const joining = !!code;
    code = joining ? normalizeCode(code) : normalizeCode(generateCode());
    if (code.length < 16) throw new Error("That sync code is too short.");
    const keys = await deriveKeys(code);
    if (joining) {
      const res = await this.request(keys, "GET");
      if (res.status === 404) throw new Error("No synced data was found for that code. Check it and try again.");
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Sync server error (${res.status}).`);
    }
    this.keys = keys;
    this.code = code;
    this.mode = "code";
    this.version = 0;
    // A new account starts from this device's data; a joined one from the remote copy.
    this.dirty = new Set(joining ? [] : SYNCED);
    await Promise.all([settings.set("sync-code", code), settings.set("sync-version", 0), settings.set("sync-dirty", [...this.dirty])]);
    await this.sync();
    return formatCode(code);
  }

  /** Stop syncing on this device. `wipe` also deletes the server copy for every device. */
  async disconnect({ wipe = false } = {}) {
    if (wipe && this.keys) {
      for (const keys of [this.keys, await this.siteKeysFor()]) {
        const res = await this.request(keys, "DELETE");
        if (!res.ok && res.status !== 404) throw new Error(`Couldn't delete the synced data (${res.status}).`);
      }
    }
    this.keys = null;
    this.code = "";
    this.mode = "";
    this.version = 0;
    this.devices = {};
    this.dirty.clear();
    clearTimeout(this.pushTimer);
    await Promise.all(["sync-code", "sync-version", "sync-dirty", "sync-last", "sync-account", "sync-site-base"].map((key) => settings.remove(key)));
    this.emit();
    this.checkAccount().catch(() => {}); // falls back to account sync when signed in
  }

  get displayCode() {
    return this.code && this.mode === "code" ? formatCode(this.code) : "";
  }

  async setDeviceName(name) {
    this.deviceName = String(name ?? "").trim().slice(0, 40) || guessDeviceName();
    await settings.set("sync-device-name", this.deviceName);
    if (this.enabled) this.sync({ tabs: true }).catch(() => {});
  }

  // ---------------------------------------------------------------- transport

  /** `version`: for a GET, the one this device has; the server answers 304 if it's still current. */
  request(keys, method, body, version) {
    return fetch(API + keys.id, {
      method,
      cache: "no-store",
      headers: {
        authorization: `Bearer ${keys.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...(version ? { "if-none-match": `"${version}"` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  // ---------------------------------------------------------------- sync

  /** Pull, merge, and push if this device has anything new. Calls are serialized. */
  sync(options = {}) {
    const run = () => this.syncNow(options);
    this.queue = (this.queue ?? Promise.resolve()).then(run, run);
    return this.queue;
  }

  async syncNow({ tabs = false } = {}) {
    if (!this.keys) return;
    try {
      const res = await this.request(this.keys, "GET", undefined, this.version);
      if (res.status === 304) {
        // Nothing new on the server.
      } else if (res.ok) {
        const record = await res.json();
        if (record.version !== this.version) await this.applyRemote(await decrypt(this.keys.key, record.data), record.version);
      } else if (res.status === 404) {
        // Nothing on the server (new account, or it was wiped): push everything.
        this.version = 0;
        for (const key of SYNCED) this.dirty.add(key);
      } else {
        throw new Error((await res.json().catch(() => ({}))).error ?? `Sync server error (${res.status}).`);
      }

      const mine = this.devices[this.deviceId];
      const tabsStale = !mine || Date.now() - (mine.at ?? 0) > TAB_PUSH_INTERVAL - 5000;
      if (this.dirty.size || this.version === 0 || (tabs && tabsStale) || !mine) await this.push();
      await this.syncSiteData();
      this.lastError = "";
      this.lastSync = Date.now();
      settings.set("sync-last", this.lastSync);
    } catch (e) {
      this.lastError = e?.name === "OperationError" ? "This sync code can't decrypt the stored data." : String(e?.message ?? e);
      console.debug("[sync]", e);
      throw e;
    } finally {
      this.emit();
    }
  }

  async applyRemote(remote, version) {
    this.applying = true;
    let changed = false;
    const remoteSettings = remote.settings ?? {};
    try {
      for (const key of SYNCED) {
        if (key === "bookmarks-hint-dismissed") {
          const dismissed = await settings.get(key);
          if (remoteSettings[key] === true && dismissed !== true) {
            await settings.set(key, true);
            changed = true;
          } else if (dismissed === true && remoteSettings[key] !== true) {
            this.dirty.add(key);
          }
          continue;
        }
        if (key === "ai-chats") {
          if (!(key in remoteSettings)) continue;
          const local = await settings.get(key);
          const merged = mergeChats(local, remoteSettings[key]);
          if (JSON.stringify(merged) !== JSON.stringify(local)) {
            await settings.set(key, merged);
            changed = true;
          }
          // This device had chats the account didn't: send them up.
          if (JSON.stringify(merged.sessions.map((s) => [s.id, s.updatedAt])) !== JSON.stringify((remoteSettings[key]?.sessions ?? []).map((s) => [s.id, s.updatedAt])))
            this.dirty.add(key);
          continue;
        }
        if (!(key in remoteSettings)) {
          // Something this device has that the account copy lacks (first sync here): push it.
          if (this.version === 0 && (await settings.get(key)) !== undefined) this.dirty.add(key);
          continue;
        }
        if (this.dirty.has(key)) continue;
        const value = remoteSettings[key];
        if (JSON.stringify(await settings.get(key)) === JSON.stringify(value)) continue;
        await settings.set(key, value);
        changed = true;
      }
    } finally {
      // Let the BroadcastChannel echoes of those writes arrive before listening again.
      setTimeout(() => (this.applying = false), 250);
    }
    this.devices = remote.devices && typeof remote.devices === "object" ? remote.devices : {};
    this.version = version;
    await settings.set("sync-version", version);
    if (changed) {
      const theme = await settings.get("theme");
      if (theme) {
        localStorage.setItem("theme", theme);
        window.changeTheme?.(theme);
      }
    }
  }

  async buildPayload() {
    const values = {};
    // Queue the reads together so SettingsManager uses a single IndexedDB transaction.
    const snapshot = await Promise.all(SYNCED.map((key) => settings.get(key)));
    for (const [index, key] of SYNCED.entries()) {
      let value = snapshot[index];
      if (value === undefined) continue;
      const limit = VALUE_LIMITS[key] ?? MAX_VALUE_BYTES;
      if (key === "ai-chats") value = fitChats(value, limit);
      else if (JSON.stringify(value).length > limit) continue; // oversized values stay local
      values[key] = value;
    }
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const devices = Object.fromEntries(Object.entries(this.devices).filter(([id, device]) => id !== this.deviceId && (device?.at ?? 0) > cutoff));
    devices[this.deviceId] = { name: this.deviceName, at: Date.now(), tabs: this.localTabs() };
    this.devices = devices;
    return { v: 1, settings: values, devices };
  }

  /** This device's open tabs (private tabs, blank pages and local blobs left out). */
  localTabs() {
    const tabs = window.tabs;
    if (!tabs || this.mode === "account") return []; // account sync doesn't carry browsing
    return tabs.tabsArr
      .filter((tab) => !tab.private)
      .map((tab) => ({ url: tab.pendingUrl ?? tab.url, title: String(tabs.titleFor(tab) ?? "").slice(0, 80) }))
      .filter((tab) => /^(https?|shadow):/i.test(tab.url ?? "") && tab.url !== "shadow://new" && tab.url.length < 500)
      .slice(0, 30);
  }

  async push(retry = true) {
    const pushed = [...this.dirty];
    const data = await encrypt(this.keys.key, await this.buildPayload());
    const res = await this.request(this.keys, "PUT", { data, baseVersion: this.version });
    if (res.status === 409 && retry) {
      const record = await res.json();
      await this.applyRemote(await decrypt(this.keys.key, record.data), record.version);
      return this.push(false);
    }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Sync server error (${res.status}).`);
    this.version = (await res.json()).version;
    for (const key of pushed) this.dirty.delete(key);
    await Promise.all([settings.set("sync-version", this.version), settings.set("sync-dirty", [...this.dirty])]);
  }

  // ---------------------------------------------------------------- site data

  /** The site data record's id, token and key: derived from the code, apart from the settings record's. */
  async siteKeysFor() {
    if (this.siteKeys?.code !== this.code) this.siteKeys = { code: this.code, ...(await deriveKeys(this.code, "shadow-sync-site-v1")) };
    return this.siteKeys;
  }

  /** Merge proxied sites' cookies, storage and files with the account's copy (sync-sitedata.js). */
  async syncSiteData(retry = true) {
    const flags = await Promise.all(SECTIONS.map((section) => settings.get(sectionSetting(section))));
    const enabled = Object.fromEntries(SECTIONS.map((section, i) => [section, flags[i] !== false]));
    // Cookies go through the proxy's controller: until it has started, they wait (left as they are).
    const controller = window.tabs?.controller;
    if (!controller) enabled.cookies = false;
    if (!Object.values(enabled).some(Boolean)) return;
    const keys = await this.siteKeysFor();

    // What this device last synced, for this account only.
    const saved = await settings.get("sync-site-base");
    const known = saved?.id === keys.id ? saved : null;
    const local = await collect(enabled, controller);
    let res = await this.request(keys, "GET", undefined, known?.version);
    if (res.status === 304) {
      // The server has what this device last synced: done, unless something changed here.
      if (unchangedSince(known.sections, local)) return;
      res = await this.request(keys, "GET");
    }
    if (!res.ok && res.status !== 404) throw new Error((await res.json().catch(() => ({}))).error ?? `Sync server error (${res.status}).`);
    const stored = res.ok ? await res.json() : null;
    const remote = stored ? await decrypt(keys.key, stored.data, true) : {};
    // No record on the server (new, or wiped from another device) starts over from this device's
    // data instead of reading as "everything was deleted".
    const base = stored && known ? known.sections : {};

    const plan = planSync({ base, local, remote, enabled });
    for (const section of plan.applyHere) await apply(section, local[section], plan.record[section], controller);

    this.siteNote = "";
    let version = stored?.version;
    if (plan.push || !stored) {
      // Too big for one record: leave the largest kinds as the server has them until they fit.
      let record = plan.record;
      let data = await encrypt(keys.key, record, true);
      for (const section of ["files", "session", "local", "cookies"]) {
        if (data.length <= SITE_MAX_BYTES) break;
        record = { ...record, [section]: remote[section] };
        if (!record[section]) delete record[section];
        plan.base[section] = base[section];
        if (!plan.base[section]) delete plan.base[section];
        this.siteNote = "Some site data is too large to sync.";
        data = await encrypt(keys.key, record, true);
      }
      if (data.length > SITE_MAX_BYTES) throw new Error("Site data is too large to sync.");
      const put = await this.request(keys, "PUT", { data, baseVersion: stored?.version ?? 0 });
      if (put.status === 409 && retry) return this.syncSiteData(false); // another device wrote first: merge again
      if (!put.ok) throw new Error((await put.json().catch(() => ({}))).error ?? `Sync server error (${put.status}).`);
      ({ version } = await put.json());
    }
    await settings.set("sync-site-base", { id: keys.id, version, sections: plan.base });
  }

  // ---------------------------------------------------------------- other devices

  /** [{device, url, title}] for every tab open on the user's other devices. */
  remoteTabs() {
    const out = [];
    for (const [id, device] of Object.entries(this.devices)) {
      if (id === this.deviceId || !Array.isArray(device?.tabs)) continue;
      for (const tab of device.tabs) out.push({ device: device.name || "Other device", url: tab.url, title: tab.title });
    }
    return out;
  }

  otherDevices() {
    return Object.entries(this.devices)
      .filter(([id]) => id !== this.deviceId)
      .map(([id, device]) => ({ id, name: device?.name || "Other device", at: device?.at ?? 0, tabs: Array.isArray(device?.tabs) ? device.tabs : [] }))
      .sort((a, b) => b.at - a.at);
  }
}

function formatCode(code) {
  return normalizeCode(code).match(/.{1,5}/g)?.join("-") ?? "";
}

function guessDeviceName() {
  const ua = navigator.userAgent;
  const os = /CrOS/.test(ua) ? "Chromebook" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
  return `${os} · ${browser}`;
}

export const shadowSync = new ShadowSync();
window.shadowSync = shadowSync;
shadowSync.onChange(() => {
  if (shadowSync.lastError && shadowSync.lastError !== shadowSync.shownError && !document.hidden && navigator.onLine) {
    shadowSync.shownError = shadowSync.lastError;
    toast(shadowSync.lastError, { title: "Sync problem", timeout: 5000 });
  }
});
