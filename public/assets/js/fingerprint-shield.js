// Fingerprint shield (experimental, off by default: the "fingerprint-shield" setting).
//
// Makes every Shadow user look like the same generic browser to the sites they visit, so that,
// behind Shadow's shared exit IP and shared TLS fingerprint, a tracker can't tell them apart. See
// FINGERPRINT-SHIELD.md for the research this is built on and the full list of signals.
//
// Three layers:
//
// 1. Uniform values (fp-profile.js) for everything a page has no real use for: hardware, GPU,
//    fonts, screen, audio stack, canvas/WebGL/audio read-back, plugins-era navigator fields,
//    battery, network, storage quota, permissions, voices, media devices. Everyone, always.
//
// 2. Per-caller values (fp-attribution.js) for what pages do use: the timezone. Scripts that act
//    like fingerprinters (or come from a known vendor) get the exit server's timezone, which is
//    also what Fingerprint Pro's VPN check compares against the IP; the page's own code keeps the
//    user's, so clocks and calendars stay right.
//
// 3. An egress scrubber (fp-egress.js) for whatever still gets read raw and shipped off: the
//    user's real timezone name, screen size, GPU string or user agent in a request leaving the
//    page is replaced with the profile's before it goes.
//
// Every interceptor goes through Scramjet's Proxy/Trap, which install over the native member at
// its owner without moving it and keep its name, length, descriptor shape and native toString,
// the things CreepJS and the commercial bot scripts check for tampering. Objects handed back to
// the page are made in the page's own realm. Iframes the page makes get the same treatment
// (Scramjet hooks every same-origin subframe, which reaches onDocument), and workers get
// fp-worker.js's preamble, so the main thread, its iframes and its workers all agree, which is
// CreepJS's other big check.

import { buildProfile, brandHeader } from "/assets/js/fp-profile.js";
import { Attribution } from "/assets/js/fp-attribution.js";
import { workerPreamble } from "/assets/js/fp-worker.js";
import { Scrubber } from "/assets/js/fp-egress.js";

const GENERIC_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "math", "emoji", "fangsong", "inherit", "initial", "unset", "revert"]);

/** The shell's shield state: one per browser, shared by every proxied document. */
export class Shield {
  constructor({ timezoneMode = "smart", debug = false, log = null } = {}) {
    this.timezoneMode = ["smart", "egress", "real"].includes(timezoneMode) ? timezoneMode : "smart";
    this.debug = debug;
    this.log = log;
    this.egress = { timezone: "America/New_York", language: "en-US" };
    this.profile = buildProfile({ egress: this.egress });
    this.realTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.documents = new WeakMap(); // window -> Attribution
    this.flagged = new Map(); // script URL -> why, across documents (fp-attribution.js)
    this.trackerWorkers = new Set(); // worker script URLs a flagged script started
    this.ready = this.loadEgress();
    this.scrubber = new Scrubber(this);
  }

  async loadEgress() {
    try {
      const r = await fetch("/v1/api/egress", { cache: "no-store" });
      if (r.ok) {
        const e = await r.json();
        if (typeof e.timezone === "string" && e.timezone) this.egress.timezone = e.timezone;
        if (typeof e.language === "string" && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(e.language)) this.egress.language = e.language;
      }
    } catch {}
    this.profile = buildProfile({ egress: this.egress });
    this.scrubber = new Scrubber(this);
    this.preambles = null;
  }

  report(kind, what, detail = "") {
    if (!this.debug) return;
    console.info(`[shield] ${kind}: ${String(what).slice(0, 200)}${detail ? ` (${detail})` : ""}`);
    this.log?.(kind, what, detail);
  }

  /** The timezone trackers get, or null when it's the same as the user's (nothing to hide). */
  get trackerTimezone() {
    if (this.timezoneMode === "real") return null;
    return this.profile.timezone === this.realTimezone ? null : this.profile.timezone;
  }

  /**
   * data: URL of the script that goes first in every worker a page starts (tabs.js shieldWorkers).
   * A worker started by a flagged script gets the trackers' timezone, like its creator does, so the
   * window and the worker agree for that script too.
   */
  workerDataUrl(scriptUrl) {
    const tracker = this.timezoneMode === "egress" || (this.timezoneMode === "smart" && !!scriptUrl && this.trackerWorkers.has(scriptUrl));
    this.preambles ??= {};
    const key = tracker ? "tracker" : "page";
    if (!this.preambles[key]) {
      const source = workerPreamble(this.profile, { timezone: tracker ? this.trackerTimezone : null });
      let bin = "";
      for (const byte of new TextEncoder().encode(source)) bin += String.fromCharCode(byte);
      this.preambles[key] = "data:text/javascript;charset=utf-8;base64," + btoa(bin);
    }
    return this.preambles[key];
  }

  /** Request headers the profile implies, for ShadowPlugin's request hook. `headers`: [name, value][]. */
  fixHeaders(headers) {
    const p = this.profile;
    const set = (name, value) => {
      const i = headers.findIndex(([n]) => n.toLowerCase() === name);
      if (value === null) {
        if (i !== -1) headers.splice(i, 1);
      } else if (i !== -1) headers[i][1] = value;
      else headers.push([name, value]);
    };
    const has = (name) => headers.some(([n]) => n.toLowerCase() === name);
    set("user-agent", p.userAgent);
    set("accept-language", p.acceptLanguage);
    set("dnt", null);
    set("sec-gpc", null);
    if (p.uaData) {
      if (has("sec-ch-ua-platform")) set("sec-ch-ua-platform", `"${p.uaData.platform}"`);
      if (has("sec-ch-ua-mobile")) set("sec-ch-ua-mobile", p.uaData.mobile ? "?1" : "?0");
      if (!has("sec-ch-ua")) set("sec-ch-ua", brandHeader(p));
      if (has("sec-ch-ua-platform-version")) set("sec-ch-ua-platform-version", `"${p.uaData.platformVersion}"`);
      if (has("sec-ch-ua-arch")) set("sec-ch-ua-arch", `"${p.uaData.architecture}"`);
      if (has("sec-ch-ua-bitness")) set("sec-ch-ua-bitness", `"${p.uaData.bitness}"`);
      if (has("sec-ch-ua-model")) set("sec-ch-ua-model", `"${p.uaData.model}"`);
      if (has("sec-ch-ua-wow64")) set("sec-ch-ua-wow64", "?0");
      if (has("sec-ch-ua-form-factors")) set("sec-ch-ua-form-factors", p.uaData.formFactors.map((f) => `"${f}"`).join(", "));
    } else {
      for (const n of ["sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform"]) set(n, null);
    }
    // Client hints the browser fills in for Shadow's own origin, which describe the real device.
    for (const n of ["sec-ch-dpr", "dpr", "sec-ch-viewport-width", "viewport-width", "sec-ch-device-memory", "device-memory", "sec-ch-prefers-color-scheme", "sec-ch-prefers-reduced-motion", "rtt", "downlink", "ect", "sec-ch-ua-full-version"]) {
      if (!has(n)) continue;
      const v = { "sec-ch-dpr": String(p.devicePixelRatio), dpr: String(p.devicePixelRatio), "sec-ch-device-memory": String(p.deviceMemory), "device-memory": String(p.deviceMemory), "sec-ch-prefers-color-scheme": p.media["prefers-color-scheme"], "sec-ch-prefers-reduced-motion": p.media["prefers-reduced-motion"], rtt: String(p.connection.rtt), downlink: String(p.connection.downlink), ect: p.connection.effectiveType }[n];
      set(n, v ?? null);
    }
    return headers;
  }

  /** Letterbox size for a box of `width`x`height` CSS px, or null when letterboxing doesn't apply. */
  letterboxFor(width, height) {
    const lb = this.profile.letterbox;
    if (!lb) return null;
    const w = Math.max(lb.stepX, Math.min(lb.maxWidth, Math.floor(width / lb.stepX) * lb.stepX));
    const h = Math.max(lb.stepY, Math.min(lb.maxHeight, Math.floor(height / lb.stepY) * lb.stepY));
    return { width: w, height: h };
  }

  attributionFor(win) {
    return this.documents.get(win);
  }
}

// ---------------------------------------------------------------------------------- timezone math
// Shell-realm Intl/Date: the shell is never shielded, so these are the browser's own.

const zoneFormats = new Map();
function zoneFormat(tz) {
  let f = zoneFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" });
    zoneFormats.set(tz, f);
  }
  return f;
}
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The wall-clock fields of instant `t` in `tz`, and its UTC offset in minutes (east positive). */
function zoned(tz, t) {
  const p = {};
  for (const { type, value } of zoneFormat(tz).formatToParts(t)) p[type] = value;
  let year = +p.year;
  if (p.era === "BC") year = 1 - year;
  const ms = ((t % 1000) + 1000) % 1000;
  const asUtc = new Date(0);
  asUtc.setUTCFullYear(year, +p.month - 1, +p.day);
  asUtc.setUTCHours(+p.hour % 24, +p.minute, +p.second, ms);
  return { year, month: +p.month - 1, day: +p.day, hours: +p.hour % 24, minutes: +p.minute, seconds: +p.second, ms, weekday: WEEKDAYS[p.weekday], offset: Math.round((asUtc.getTime() - t) / 60000) };
}

const zoneNames = new Map();
function zoneLongName(tz, t) {
  const key = `${tz}|${new Date(t).getUTCMonth()}`;
  let n = zoneNames.get(key);
  if (n === undefined) {
    try {
      n = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "long" }).formatToParts(t).find((x) => x.type === "timeZoneName")?.value || "Coordinated Universal Time";
    } catch {
      n = "Coordinated Universal Time";
    }
    zoneNames.set(key, n);
  }
  return n;
}

const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, "0");
function gmtOffset(offset) {
  return `GMT${offset < 0 ? "-" : "+"}${pad(Math.trunc(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
}
function dateString(z) {
  const y = z.year < 0 ? `-${pad(z.year, 6)}` : pad(z.year, 4);
  return `${DAY_NAMES[z.weekday]} ${MONTH_NAMES[z.month]} ${pad(z.day)} ${y}`;
}
function timeString(z, tz, t) {
  return `${pad(z.hours)}:${pad(z.minutes)}:${pad(z.seconds)} ${gmtOffset(z.offset)} (${zoneLongName(tz, t)})`;
}
/** Epoch ms for wall-clock fields read as `tz` local time (Date's multi-argument constructor). */
function fromZoned(tz, fields) {
  const [y, mo = 0, d = 1, h = 0, mi = 0, s = 0, ms = 0] = fields;
  const guess = new Date(0);
  guess.setUTCFullYear(y >= 0 && y <= 99 ? 1900 + y : y, mo, d);
  guess.setUTCHours(h, mi, s, ms);
  let t = guess.getTime();
  if (!Number.isFinite(t)) return NaN;
  const first = zoned(tz, t).offset;
  t -= first * 60000;
  const second = zoned(tz, t).offset;
  if (second !== first) t -= (second - first) * 60000;
  return t;
}

// ---------------------------------------------------------------------------------- font helpers

/** Split a CSS font-family list into lowercase names without quotes. */
function families(value) {
  const out = [];
  for (const part of String(value || "").split(",")) {
    const name = part.trim().replace(/^(['"])(.*)\1$/, "$2").trim().toLowerCase();
    if (name) out.push(name);
  }
  return out;
}
const quoteFamily = (f) => (GENERIC_FAMILIES.has(f) ? f : `"${f.replace(/"/g, "")}"`);

// ---------------------------------------------------------------------------------- the install

/**
 * Shield one proxied document. Runs from tabs.js onDocument, after Scramjet hooks the document and
 * before any of its scripts.
 */
export function installShield(win, client, shield) {
  if (!client?.Proxy || !client?.Trap) return null;
  const P = shield.profile;
  const attribution = new Attribution(client, { report: (k, w, d) => shield.report(k, w, d), mode: shield.timezoneMode === "egress" ? "all" : "smart", shared: shield.flagged });
  shield.documents.set(win, attribution);
  const doc = win.document;

  const safe = (label, fn) => {
    try {
      fn();
    } catch (e) {
      if (shield.debug) console.warn(`[shield] ${label} not installed`, e);
    }
  };
  const trap = (path, get) => safe(path, () => client.Trap(path, { get }));
  const proxy = (path, handler) => safe(path, () => client.Proxy(path, handler));
  const own = (obj, prop) => {
    for (let o = obj; o; o = Object.getPrototypeOf(o)) {
      const d = Object.getOwnPropertyDescriptor(o, prop);
      if (d) return d;
    }
    return undefined;
  };
  // Natives captured before anything here wraps them, called with page objects as receivers.
  const N = {
    isConnected: own(win.Node.prototype, "isConnected")?.get,
    getClientRects: win.Element.prototype.getClientRects,
    getBoundingClientRect: win.Element.prototype.getBoundingClientRect,
    getComputedStyle: win.getComputedStyle,
    createElement: win.Document.prototype.createElement,
    toDataURL: win.HTMLCanvasElement.prototype.toDataURL,
    toBlob: win.HTMLCanvasElement.prototype.toBlob,
    canvasWidth: own(win.HTMLCanvasElement.prototype, "width"),
    canvasHeight: own(win.HTMLCanvasElement.prototype, "height"),
    ctx2dCanvas: own(win.CanvasRenderingContext2D?.prototype, "canvas")?.get,
    ctx2dFont: own(win.CanvasRenderingContext2D?.prototype, "font"),
    measureText: win.CanvasRenderingContext2D?.prototype.measureText,
    offCtxCanvas: own(win.OffscreenCanvasRenderingContext2D?.prototype || {}, "canvas")?.get,
    offWidth: own(win.OffscreenCanvas?.prototype || {}, "width")?.get,
    offHeight: own(win.OffscreenCanvas?.prototype || {}, "height")?.get,
    gl1Canvas: own(win.WebGLRenderingContext?.prototype || {}, "canvas")?.get,
    gl2Canvas: own(win.WebGL2RenderingContext?.prototype || {}, "canvas")?.get,
    textContent: own(win.Node.prototype, "textContent")?.get,
    childElementCount: own(win.Element.prototype, "childElementCount")?.get,
    fontsForEach: win.FontFaceSet?.prototype.forEach,
    fontsSize: own(win.FontFaceSet?.prototype || {}, "size")?.get,
    fontFamily: own(win.FontFace?.prototype || {}, "family")?.get,
    docFonts: own(win.Document.prototype, "fonts")?.get,
    channelData: win.AudioBuffer?.prototype.getChannelData,
    bufferChannels: own(win.AudioBuffer?.prototype || {}, "numberOfChannels")?.get,
    bufferRate: own(win.AudioBuffer?.prototype || {}, "sampleRate")?.get,
    nodeContext: own(win.AudioNode?.prototype || {}, "context")?.get,
    oscFrequency: own(win.OscillatorNode?.prototype || {}, "frequency")?.get,
    oscType: own(win.OscillatorNode?.prototype || {}, "type")?.get,
    paramValue: own(win.AudioParam?.prototype || {}, "value")?.get,
    offlineLength: own(win.OfflineAudioContext?.prototype || {}, "length")?.get,
    contextRate: own(win.BaseAudioContext?.prototype || {}, "sampleRate")?.get,
    permissionName: own(win.PermissionStatus?.prototype || {}, "name")?.get,
    deviceKind: own(win.MediaDeviceInfo?.prototype || {}, "kind")?.get,
    voiceName: own(win.SpeechSynthesisVoice?.prototype || {}, "name")?.get,
    eventTarget: own(win.Event.prototype, "target")?.get,
    innerWidth: own(win, "innerWidth")?.get,
    innerHeight: own(win, "innerHeight")?.get,
  };
  const pageArray = (items) => win.Array.from(items);

  // -------------------------------------------------------------------- navigator
  // userAgent and language are read by nearly every script, so they don't count towards the
  // navigator-enumeration family (and don't cost a stack walk); the rarer fields do.
  const COMMON = new Set(["userAgent", "appVersion", "language"]);
  const navFamily = (prop) => COMMON.has(prop) || attribution.count("navigator", 5);
  const navValues = {
    userAgent: P.userAgent,
    appVersion: P.appVersion,
    platform: P.platform,
    vendor: P.vendor,
    language: P.language,
    hardwareConcurrency: P.hardwareConcurrency,
    deviceMemory: P.deviceMemory,
    maxTouchPoints: P.maxTouchPoints,
    doNotTrack: P.doNotTrack,
  };
  if (P.oscpu) navValues.oscpu = P.oscpu;
  if (P.buildID) navValues.buildID = P.buildID;
  for (const [prop, value] of Object.entries(navValues)) {
    if (!own(win.Navigator.prototype, prop)) continue;
    trap(`Navigator.prototype.${prop}`, () => {
      navFamily(prop);
      return value;
    });
  }
  let languages = null;
  trap("Navigator.prototype.languages", () => {
    navFamily("languages");
    return (languages ??= win.Object.freeze(pageArray(P.languages)));
  });

  // User-agent client hints. Brands keep the real browser's (its real major version), the rest is the profile's.
  if (P.uaData && win.NavigatorUAData) {
    const U = P.uaData;
    trap("NavigatorUAData.prototype.platform", () => U.platform);
    trap("NavigatorUAData.prototype.mobile", () => U.mobile);
    proxy("NavigatorUAData.prototype.getHighEntropyValues", {
      apply(ctx) {
        attribution.touch("ua-hints");
        const fix = (v) => {
          if (!v || typeof v !== "object") return v;
          if ("platform" in v) v.platform = U.platform;
          if ("mobile" in v) v.mobile = U.mobile;
          if ("platformVersion" in v) v.platformVersion = U.platformVersion;
          if ("architecture" in v) v.architecture = U.architecture;
          if ("bitness" in v) v.bitness = U.bitness;
          if ("model" in v) v.model = U.model;
          if ("wow64" in v) v.wow64 = U.wow64;
          if ("formFactors" in v) v.formFactors = pageArray(U.formFactors);
          return v;
        };
        ctx.return(ctx.call().then(fix));
      },
    });
    proxy("NavigatorUAData.prototype.toJSON", {
      apply(ctx) {
        const v = ctx.call();
        if (v && typeof v === "object") {
          v.platform = U.platform;
          v.mobile = U.mobile;
        }
        ctx.return(v);
      },
    });
  }

  // NetworkInformation: generic values; ChromeOS/Android-only members removed so the object has
  // the shape it has on the profile's platform.
  if (win.NetworkInformation) {
    for (const [prop, value] of Object.entries(P.connection)) trap(`NetworkInformation.prototype.${prop}`, () => (attribution.touch("connection"), value));
    if (P.uaData && !P.uaData.mobile)
      for (const prop of ["type", "downlinkMax", "ontypechange"])
        safe(`NetworkInformation.${prop}`, () => {
          if (Object.getOwnPropertyDescriptor(win.NetworkInformation.prototype, prop)?.configurable) delete win.NetworkInformation.prototype[prop];
        });
  }

  // Battery: a desktop on mains power.
  if (win.BatteryManager) {
    for (const [prop, value] of Object.entries(P.battery)) trap(`BatteryManager.prototype.${prop}`, () => value);
    proxy("Navigator.prototype.getBattery", { apply: () => void attribution.touch("battery") });
  }

  // Storage quota is ~60% of the disk, and its size tells incognito apart; usage is shared by
  // every proxied site (one origin), so it isn't reported either.
  proxy("StorageManager.prototype.estimate", {
    apply(ctx) {
      attribution.touch("storage");
      ctx.return(
        ctx.call().then((v) => {
          if (v && typeof v === "object") {
            v.quota = P.storageQuota;
            v.usage = 0;
            if ("usageDetails" in v) v.usageDetails = new win.Object();
          }
          return v;
        }),
      );
    },
  });
  if (win.MemoryInfo) trap("MemoryInfo.prototype.jsHeapSizeLimit", () => P.jsHeapSizeLimit);

  // Permissions: a fresh profile's states, never what was granted to Shadow's (shared) origin.
  if (win.PermissionStatus && N.permissionName) {
    trap("PermissionStatus.prototype.state", (ctx) => {
      attribution.count("permissions", 4);
      let name = "";
      try {
        name = N.permissionName.call(ctx.this);
      } catch {}
      return P.permissions[name] || "prompt";
    });
  }
  if (win.Notification) trap("Notification.permission", () => "default");

  // Speech voices: only the network voices every desktop Chrome has, not the OS's.
  if (win.SpeechSynthesis && N.voiceName) {
    proxy("SpeechSynthesis.prototype.getVoices", {
      apply(ctx) {
        attribution.touch("voices");
        const all = ctx.call();
        ctx.return(win.Array.prototype.filter.call(all, (v) => /^Google /.test(N.voiceName.call(v))));
      },
    });
  }

  // Keyboard layout: refused, the way Chrome refuses it to any frame without the permission.
  if (win.Keyboard) {
    proxy("Keyboard.prototype.getLayoutMap", {
      apply(ctx) {
        attribution.touch("keyboard");
        ctx.return(win.Promise.reject(new win.DOMException("getLayoutMap() must be called from a top-level browsing context or allowed by the permission policy.", "NotAllowedError")));
      },
    });
  }

  // Media devices: one of each kind at most (before permission they carry no ids or labels).
  if (win.MediaDevices && N.deviceKind) {
    proxy("MediaDevices.prototype.enumerateDevices", {
      apply(ctx) {
        attribution.touch("media-devices");
        ctx.return(
          ctx.call().then((list) => {
            const seen = new Set();
            return win.Array.prototype.filter.call(list, (d) => {
              const kind = N.deviceKind.call(d);
              if (seen.has(kind)) return false;
              seen.add(kind);
              return true;
            });
          }),
        );
      },
    });
  }

  // WebGPU adapter identity.
  if (win.GPUAdapterInfo) for (const [prop, value] of Object.entries(P.gpuAdapter)) trap(`GPUAdapterInfo.prototype.${prop}`, () => (attribution.touch("webgpu"), value));

  // Local Font Access: refused.
  if (typeof win.queryLocalFonts === "function")
    proxy("queryLocalFonts", { apply: (ctx) => ctx.return((attribution.touch("fonts"), win.Promise.reject(new win.DOMException("Permission denied.", "NotAllowedError")))) });

  // -------------------------------------------------------------------- screen and window
  const S = P.screen;
  for (const prop of ["width", "height", "availWidth", "availHeight", "availTop", "availLeft", "colorDepth", "pixelDepth"])
    if (own(win.Screen.prototype, prop)) trap(`Screen.prototype.${prop}`, () => (attribution.count("screen", 3), S[prop]));
  if (own(win.Screen.prototype, "isExtended")) trap("Screen.prototype.isExtended", () => false);
  if (win.ScreenOrientation) {
    trap("ScreenOrientation.prototype.type", () => (P.screen.width >= P.screen.height ? "landscape-primary" : "portrait-primary"));
    trap("ScreenOrientation.prototype.angle", () => 0);
  }
  const winTrap = (prop, get) => safe(prop, () => own(win, prop)?.get && client.RawTrap(win, prop, { get }));
  winTrap("devicePixelRatio", () => P.devicePixelRatio);
  // A maximised window: outer size from the profile, never smaller than the page itself.
  winTrap("outerWidth", () => Math.max(P.window.outerWidth, N.innerWidth?.call(win) || 0));
  winTrap("outerHeight", () => Math.max(P.window.outerHeight, N.innerHeight?.call(win) || 0));
  for (const prop of ["screenX", "screenLeft"]) winTrap(prop, () => P.window.screenX);
  for (const prop of ["screenY", "screenTop"]) winTrap(prop, () => P.window.screenY);

  // -------------------------------------------------------------------- media queries
  installMediaQueries(win, client, P, attribution, safe);

  // -------------------------------------------------------------------- locale and timezone
  installTime(win, client, shield, attribution, proxy, safe);

  // -------------------------------------------------------------------- canvas
  const marks = new WeakMap(); // canvas -> { text, gl, textured, fonts:Set, probe }
  const markOf = (canvas) => {
    let m = marks.get(canvas);
    if (!m) marks.set(canvas, (m = { text: false, gl: false, textured: false, fonts: new Set(), probe: false }));
    return m;
  };
  const hidden = (canvas) => {
    if (!(canvas instanceof win.HTMLCanvasElement)) return true; // OffscreenCanvas
    try {
      if (!N.isConnected.call(canvas)) return true;
      if (!N.getClientRects.call(canvas).length) return true;
      const r = N.getBoundingClientRect.call(canvas);
      if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0) return true;
      const cs = N.getComputedStyle.call(win, canvas);
      return cs.visibility === "hidden" || cs.opacity === "0";
    } catch {
      return true;
    }
  };
  /** Read-back of a canvas the user never sees that holds text or a WebGL drawing: the canvas
   *  fingerprint pattern (Englehardt & Narayanan 2016). Images drawn for resizing aren't text,
   *  WebGL work with uploaded textures (TensorFlow.js, games) isn't a probe. */
  const masked = (canvas) => {
    const m = marks.get(canvas);
    const rec = attribution.caller();
    const probe = m && (m.text || (m.gl && !m.textured)) && hidden(canvas);
    if (probe) attribution.touch("canvas-read", rec);
    if (probe || (rec.flagged && m)) {
      shield.report("canvas read-back", rec.url, "uniform result");
      return true;
    }
    return false;
  };
  const blanks = new Map();
  const blankCanvas = (w, h) => {
    const key = `${w}x${h}`;
    let c = blanks.get(key);
    if (!c) {
      c = N.createElement.call(doc, "canvas");
      N.canvasWidth.set.call(c, w);
      N.canvasHeight.set.call(c, h);
      blanks.set(key, c);
    }
    return c;
  };
  const sizeOf = (canvas) =>
    canvas instanceof win.HTMLCanvasElement ? [N.canvasWidth.get.call(canvas), N.canvasHeight.get.call(canvas)] : [N.offWidth?.call(canvas) || 300, N.offHeight?.call(canvas) || 150];

  proxy("HTMLCanvasElement.prototype.getContext", {
    apply(ctx) {
      if (/webgl/i.test(String(ctx.args[0]))) markOf(ctx.this).gl = true;
    },
  });
  if (win.OffscreenCanvas)
    proxy("OffscreenCanvas.prototype.getContext", {
      apply(ctx) {
        if (/webgl/i.test(String(ctx.args[0]))) markOf(ctx.this).gl = true;
      },
    });
  for (const [cls, canvasOf] of [["CanvasRenderingContext2D", N.ctx2dCanvas], ["OffscreenCanvasRenderingContext2D", N.offCtxCanvas]]) {
    if (!win[cls] || !canvasOf) continue;
    for (const method of ["fillText", "strokeText"])
      proxy(`${cls}.prototype.${method}`, {
        apply(ctx) {
          markOf(canvasOf.call(ctx.this)).text = true;
        },
      });
    proxy(`${cls}.prototype.getImageData`, {
      apply(ctx) {
        if (!masked(canvasOf.call(ctx.this))) return;
        const w = Math.abs(ctx.args[2] | 0) || 1;
        const h = Math.abs(ctx.args[3] | 0) || 1;
        try {
          ctx.return(new win.ImageData(w, h));
        } catch {}
      },
    });
  }
  // Fonts tried on one 2D context: 20+ different families is font probing (Englehardt used 50+
  // with measureText; fingerprinters have since cut their lists).
  if (N.ctx2dFont?.set)
    safe("canvas font", () =>
      client.Trap("CanvasRenderingContext2D.prototype.font", {
        set(ctx, v) {
          try {
            const m = markOf(N.ctx2dCanvas.call(ctx.this));
            if (!m.probe) {
              const f = families(String(v).replace(/^.*?\d+(\.\d+)?(px|pt|em|rem|%)\s*(\/\s*\S+\s*)?/i, ""))[0];
              if (f && !GENERIC_FAMILIES.has(f)) m.fonts.add(f);
              if (m.fonts.size >= 20) {
                m.probe = true;
                attribution.touch("canvas-fonts");
              }
            }
          } catch {}
          ctx.set(v);
        },
      }),
    );
  if (N.measureText)
    proxy("CanvasRenderingContext2D.prototype.measureText", {
      apply(ctx) {
        const canvas = N.ctx2dCanvas.call(ctx.this);
        const m = marks.get(canvas);
        if (!(m?.probe || attribution.maybeTracker())) return;
        const font = N.ctx2dFont.get.call(ctx.this);
        const swapped = withoutSystemFonts(font, webFonts());
        if (swapped === font) return;
        N.ctx2dFont.set.call(ctx.this, swapped);
        try {
          ctx.return(N.measureText.apply(ctx.this, ctx.args));
        } finally {
          N.ctx2dFont.set.call(ctx.this, font);
        }
      },
    });
  proxy("HTMLCanvasElement.prototype.toDataURL", {
    apply(ctx) {
      if (!masked(ctx.this)) return;
      const [w, h] = sizeOf(ctx.this);
      ctx.return(N.toDataURL.apply(blankCanvas(w, h), ctx.args));
    },
  });
  proxy("HTMLCanvasElement.prototype.toBlob", {
    apply(ctx) {
      if (!masked(ctx.this)) return;
      const [w, h] = sizeOf(ctx.this);
      N.toBlob.apply(blankCanvas(w, h), ctx.args);
      ctx.return(undefined);
    },
  });
  if (win.OffscreenCanvas) {
    const convert = win.OffscreenCanvas.prototype.convertToBlob;
    proxy("OffscreenCanvas.prototype.convertToBlob", {
      apply(ctx) {
        if (!masked(ctx.this)) return;
        const [w, h] = sizeOf(ctx.this);
        ctx.return(convert.apply(new win.OffscreenCanvas(w, h), ctx.args));
      },
    });
  }

  // -------------------------------------------------------------------- WebGL
  const G = P.gl;
  for (const [cls, canvasOf, extList] of [["WebGLRenderingContext", N.gl1Canvas, G.ext1], ["WebGL2RenderingContext", N.gl2Canvas, G.ext2]]) {
    if (!win[cls]) continue;
    const allowed = new Set(extList.map((e) => e.toLowerCase()));
    proxy(`${cls}.prototype.getParameter`, {
      apply(ctx) {
        const pname = ctx.args[0];
        if (pname === 0x9245 || pname === 0x9246) {
          attribution.touch("webgl-renderer");
          ctx.return(pname === 0x9245 ? G.vendor : G.renderer);
          return;
        }
        attribution.count("webgl-params", 12);
        const limit = G.limits[pname];
        const range = G.ranges[pname];
        if (limit === undefined && !range) return;
        const v = ctx.call();
        if (typeof v === "number" && limit !== undefined) ctx.return(limit < 0 ? Math.max(v, limit) : Math.min(v, limit));
        else if (range && v && typeof v.length === "number") {
          const Ctor = win[v.constructor?.name] || win.Float32Array;
          ctx.return(new Ctor([Math.min(v[0], range[0]), Math.min(v[1], range[1])]));
        } else ctx.return(v);
      },
    });
    proxy(`${cls}.prototype.getSupportedExtensions`, {
      apply(ctx) {
        attribution.touch("webgl-extensions");
        const real = ctx.call();
        if (!real) return void ctx.return(real);
        ctx.return(win.Array.prototype.filter.call(real, (e) => allowed.has(String(e).toLowerCase())));
      },
    });
    proxy(`${cls}.prototype.getExtension`, {
      apply(ctx) {
        if (!allowed.has(String(ctx.args[0]).toLowerCase())) ctx.return(null);
      },
    });
    proxy(`${cls}.prototype.getShaderPrecisionFormat`, { apply: () => void attribution.count("webgl-params", 12) });
    for (const method of ["texImage2D", "texSubImage2D", "texImage3D", "texSubImage3D", "compressedTexImage2D", "compressedTexImage3D", "texStorage2D", "texStorage3D"]) {
      if (typeof win[cls].prototype[method] !== "function") continue;
      proxy(`${cls}.prototype.${method}`, {
        apply(ctx) {
          try {
            markOf(canvasOf.call(ctx.this)).textured = true;
          } catch {}
        },
      });
    }
    proxy(`${cls}.prototype.readPixels`, {
      apply(ctx) {
        const pixels = ctx.args[6];
        if (!pixels || typeof pixels !== "object" || !ArrayBuffer.isView(pixels)) return;
        if (!masked(canvasOf.call(ctx.this))) return;
        ctx.call();
        Uint8Array.prototype.fill.call(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), 0);
        ctx.return(undefined);
      },
    });
  }

  // -------------------------------------------------------------------- fonts
  let webFontCache = null;
  let webFontCount = -1;
  /** Families the page itself loaded with @font-face/FontFace: real web fonts, never hidden. */
  const webFonts = () => {
    try {
      const set = N.docFonts.call(doc);
      const size = N.fontsSize.call(set);
      if (size !== webFontCount || !webFontCache) {
        webFontCount = size;
        webFontCache = new Set();
        N.fontsForEach.call(set, (face) => webFontCache.add(families(N.fontFamily.call(face))[0]));
      }
    } catch {
      webFontCache ??= new Set();
    }
    return webFontCache;
  };
  installFontProbes(win, client, shield, attribution, N, webFonts, safe, proxy);

  // -------------------------------------------------------------------- audio
  installAudio(win, client, P, attribution, N, safe, proxy, trap, shield);

  // -------------------------------------------------------------------- WebRTC
  // Any STUN/TURN server the page names is contacted straight from the user's browser, outside
  // the proxy, so it learns the real IP: ThreatMetrix's profiler does exactly this with its own
  // TURN server (turn:aa.online-metrix.net). With the shield on a peer connection gets no servers
  // and gathers relay candidates only, so it never makes a connection that leaves the proxy.
  const noServers = (config) => ({ ...(config && typeof config === "object" ? config : {}), iceServers: new win.Array(), iceTransportPolicy: "relay" });
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    if (typeof win[name] !== "function") continue;
    proxy(name, {
      construct(ctx) {
        attribution.touch("webrtc");
        ctx.args[0] = noServers(ctx.args[0]);
        ctx.return(ctx.call());
      },
    });
  }
  if (win.RTCPeerConnection) proxy("RTCPeerConnection.prototype.setConfiguration", { apply: (ctx) => void (ctx.args[0] = noServers(ctx.args[0])) });

  // -------------------------------------------------------------------- workers a tracker starts
  // Remembered by URL (as given and as Scramjet decodes it) so tabs.js can give them the tracker
  // preamble when Scramjet asks for their inject scripts.
  for (const name of ["Worker", "SharedWorker"]) {
    if (typeof win[name] !== "function") continue;
    proxy(name, {
      construct(ctx) {
        const rec = attribution.caller();
        if (rec.flagged) {
          const given = String(ctx.args[0]);
          for (const u of [given, (() => { try { return client.unrewriteUrl(given); } catch { return ""; } })(), (() => { try { return new URL(given, client.url.href).href; } catch { return ""; } })()]) if (u) shield.trackerWorkers.add(u);
          if (shield.trackerWorkers.size > 500) shield.trackerWorkers.delete(shield.trackerWorkers.values().next().value);
        }
        ctx.return(ctx.call());
      },
    });
  }

  // -------------------------------------------------------------------- timers for trackers
  // DrawnApart and CPU-benchmark fingerprints need fine timers. Flagged scripts get 1 ms.
  proxy("Performance.prototype.now", {
    apply(ctx) {
      if (!attribution.maybeTracker()) return;
      ctx.return(Math.floor(ctx.call()));
    },
  });

  return attribution;
}

/** A CSS font shorthand with every installed (non-web, non-generic) family dropped. */
function withoutSystemFonts(font, web) {
  const m = /^(.*?\d+(?:\.\d+)?(?:px|pt|em|rem|%|vw|vh|ex|ch)\s*(?:\/\s*\S+\s*)?)(.*)$/i.exec(String(font));
  if (!m) return font;
  const fams = families(m[2]);
  const kept = fams.filter((f) => GENERIC_FAMILIES.has(f) || web.has(f));
  if (kept.length === fams.length) return font;
  return `${m[1]}${(kept.length ? kept : ["sans-serif"]).map(quoteFamily).join(", ")}`;
}

// ---------------------------------------------------------------------------------- media queries

const MQ_OVERRIDE = new Set([
  "device-width", "device-height", "device-aspect-ratio", "resolution", "-webkit-device-pixel-ratio", "color", "color-index", "monochrome",
  "color-gamut", "dynamic-range", "video-dynamic-range", "prefers-color-scheme", "prefers-reduced-motion", "prefers-reduced-transparency",
  "prefers-reduced-data", "prefers-contrast", "forced-colors", "inverted-colors", "pointer", "hover", "any-pointer", "any-hover",
]);
const GAMUT_ORDER = ["srgb", "p3", "rec2020"];

function lengthPx(v) {
  const m = /^(-?[\d.]+)\s*(px|em|rem|in|cm|mm|pt|pc|q)?$/i.exec(v.trim());
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  const unit = (m[2] || "px").toLowerCase();
  return n * ({ px: 1, em: 16, rem: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, q: 96 / 101.6 }[unit] ?? 1);
}
function resolutionDppx(v) {
  const m = /^([\d.]+)\s*(dppx|x|dpi|dpcm)?$/i.exec(v.trim());
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  return { dppx: n, x: n, dpi: n / 96, dpcm: n / (96 / 2.54) }[(m[2] || "dppx").toLowerCase()] ?? n;
}
function ratio(v) {
  const m = /^([\d.]+)\s*(?:\/\s*([\d.]+))?$/.exec(v.trim());
  return m ? parseFloat(m[1]) / (m[2] ? parseFloat(m[2]) : 1) : NaN;
}

/** The profile's answer for one media feature, or undefined if it isn't one the profile decides. */
function evalFeature(P, expr) {
  expr = expr.trim();
  let m = /^([a-z-]+)\s*(?::\s*(.+))?$/i.exec(expr);
  let name, op, value;
  if (m) {
    name = m[1].toLowerCase();
    value = m[2];
    op = "=";
    if (name.startsWith("min-")) (name = name.slice(4)), (op = ">=");
    else if (name.startsWith("max-")) (name = name.slice(4)), (op = "<=");
  } else {
    // Range syntax: (device-width >= 1000px) or (1000px <= device-width).
    m = /^([a-z-]+)\s*(<=|>=|<|>|=)\s*(.+)$/i.exec(expr) || /^(.+?)\s*(<=|>=|<|>|=)\s*([a-z-]+)$/i.exec(expr);
    if (!m) return undefined;
    if (/^[a-z-]+$/i.test(m[1])) [, name, op, value] = m;
    else {
      [, value, op, name] = m;
      op = { "<": ">", ">": "<", "<=": ">=", ">=": "<=", "=": "=" }[op];
    }
    name = name.toLowerCase();
  }
  if (!MQ_OVERRIDE.has(name)) return undefined;
  const S = P.screen;
  const num = {
    "device-width": [S.width, lengthPx],
    "device-height": [S.height, lengthPx],
    "device-aspect-ratio": [S.width / S.height, ratio],
    resolution: [P.devicePixelRatio, resolutionDppx],
    "-webkit-device-pixel-ratio": [P.devicePixelRatio, parseFloat],
    color: [P.media.color, parseFloat],
    "color-index": [0, parseFloat],
    monochrome: [0, parseFloat],
  }[name];
  if (num) {
    const [actual, parse] = num;
    if (value === undefined) return actual !== 0;
    const want = parse(value);
    if (Number.isNaN(want)) return false;
    const eps = 1e-6;
    return { "=": Math.abs(actual - want) < eps, ">=": actual >= want - eps, "<=": actual <= want + eps, ">": actual > want + eps, "<": actual < want - eps }[op];
  }
  const actual = P.media[name];
  if (value === undefined) return actual !== "none" && actual !== "no-preference";
  value = value.trim().toLowerCase();
  if (name === "color-gamut") return GAMUT_ORDER.indexOf(actual) >= GAMUT_ORDER.indexOf(value) && GAMUT_ORDER.includes(value);
  if (name === "dynamic-range" || name === "video-dynamic-range") return value === "standard";
  return actual === value;
}

/** Evaluate a media query list, deferring features the profile doesn't decide to `native(feature)`. */
function evalMediaQuery(P, query, native) {
  let touched = false;
  const results = [];
  for (const part of splitTop(query, ",")) {
    let q = part.trim();
    if (!q) continue;
    let negate = false;
    const lead = /^(not|only)\s+/i.exec(q);
    if (lead) {
      negate = lead[1].toLowerCase() === "not";
      q = q.slice(lead[0].length);
    }
    let ok = true;
    for (const term of splitTop(q, /\s+and\s+/i)) {
      const t = term.trim();
      if (!t) continue;
      if (t[0] !== "(") {
        // A media type.
        const type = t.toLowerCase();
        if (type !== "all" && type !== "screen") ok = false;
        continue;
      }
      const inner = t.slice(1, -1);
      const v = evalFeature(P, inner);
      if (v === undefined) ok = ok && native(t);
      else {
        touched = true;
        ok = ok && v;
      }
    }
    results.push(negate ? !ok : ok);
  }
  return touched ? results.some(Boolean) : undefined;
}

function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let last = 0;
  const re = typeof sep === "string" ? null : new RegExp(sep.source, "gi");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0) {
      if (re) {
        re.lastIndex = i;
        const m = re.exec(s);
        if (m && m.index === i) {
          out.push(s.slice(last, i));
          last = i + m[0].length;
          i = last - 1;
        }
      } else if (c === sep) {
        out.push(s.slice(last, i));
        last = i + 1;
      }
    }
  }
  out.push(s.slice(last));
  return out;
}

function installMediaQueries(win, client, P, attribution, safe) {
  const overrides = new WeakMap(); // MediaQueryList -> { media, matches }
  safe("matchMedia", () =>
    client.Proxy("matchMedia", {
      apply(ctx) {
        const query = String(ctx.args[0]);
        const native = (feature) => {
          try {
            return ctx.fn.call(win, feature).matches;
          } catch {
            return false;
          }
        };
        let result;
        try {
          result = evalMediaQuery(P, query, native);
        } catch {
          return;
        }
        if (result === undefined) return;
        attribution.count("media-queries", 5);
        const list = ctx.fn.call(win, result ? "all" : "not all");
        overrides.set(list, { media: query.trim().replace(/\s+/g, " ").toLowerCase(), matches: result });
        ctx.return(list);
      },
    }),
  );
  safe("MediaQueryList", () => {
    client.Trap("MediaQueryList.prototype.matches", { get: (ctx) => overrides.get(ctx.this)?.matches ?? ctx.get() });
    client.Trap("MediaQueryList.prototype.media", { get: (ctx) => overrides.get(ctx.this)?.media ?? ctx.get() });
  });
}

// ---------------------------------------------------------------------------------- time

function installTime(win, client, shield, attribution, proxy, safe) {
  const P = shield.profile;
  const locale = P.language;
  const tz = shield.trackerTimezone;
  const getTime = Date.prototype.getTime;
  const timeOf = (d) => {
    try {
      return getTime.call(d);
    } catch {
      return NaN;
    }
  };
  /** The timezone for the caller of an explicit timezone probe, or null for the real one. */
  const probeZone = () => (tz && attribution.worthProbing() && attribution.isTracker(attribution.touch("timezone")) ? tz : null);
  /** Same, for the hot Date getters: no stack walk while no script here is flagged. */
  const hotZone = () => (tz && attribution.maybeTracker() ? tz : null);

  // Default locale: the profile's, for every caller (it matches navigator.language and Accept-Language).
  const withDefaults = (args, localeAt, optionsAt, zone) => {
    if (args[localeAt] === undefined || (Array.isArray(args[localeAt]) && !args[localeAt].length)) args[localeAt] = locale;
    if (zone) {
      const opts = args[optionsAt];
      if (opts === undefined || opts === null) args[optionsAt] = { timeZone: zone };
      else if (typeof opts === "object" && opts.timeZone === undefined) args[optionsAt] = { ...opts, timeZone: zone };
    }
  };
  for (const name of ["DateTimeFormat", "NumberFormat", "Collator", "PluralRules", "RelativeTimeFormat", "ListFormat", "DisplayNames", "Segmenter", "DurationFormat"]) {
    if (typeof win.Intl?.[name] !== "function") continue;
    const dated = name === "DateTimeFormat";
    proxy(`Intl.${name}`, {
      construct(ctx) {
        withDefaults(ctx.args, 0, 1, dated ? probeZone() : null);
        ctx.return(ctx.call());
      },
      apply(ctx) {
        withDefaults(ctx.args, 0, 1, dated ? probeZone() : null);
        ctx.return(ctx.call());
      },
    });
  }
  for (const [path, zoned_] of [
    ["Date.prototype.toLocaleString", true],
    ["Date.prototype.toLocaleDateString", true],
    ["Date.prototype.toLocaleTimeString", true],
    ["Number.prototype.toLocaleString", false],
    ["BigInt.prototype.toLocaleString", false],
  ])
    proxy(path, { apply: (ctx) => withDefaults(ctx.args, 0, 1, zoned_ ? hotZone() : null) });
  proxy("String.prototype.localeCompare", { apply: (ctx) => withDefaults(ctx.args, 1, 2, null) });

  if (!tz) return; // the user's own zone is the exit's (or timezone mode is "real")

  const local = (field) => ({
    apply(ctx) {
      const zone = field === "offset" ? probeZone() : hotZone();
      if (!zone) return;
      const t = timeOf(ctx.this);
      if (Number.isNaN(t)) return;
      const z = zoned(zone, t);
      ctx.return(field === "offset" ? -z.offset : z[field]);
    },
  });
  proxy("Date.prototype.getTimezoneOffset", local("offset"));
  for (const [method, field] of [["getFullYear", "year"], ["getMonth", "month"], ["getDate", "day"], ["getDay", "weekday"], ["getHours", "hours"], ["getMinutes", "minutes"], ["getSeconds", "seconds"]])
    proxy(`Date.prototype.${method}`, local(field));
  proxy("Date.prototype.getYear", {
    apply(ctx) {
      const zone = hotZone();
      if (!zone) return;
      const t = timeOf(ctx.this);
      if (!Number.isNaN(t)) ctx.return(zoned(zone, t).year - 1900);
    },
  });
  const stringer = (fn) => ({
    apply(ctx) {
      const zone = probeZone();
      if (!zone) return;
      const t = timeOf(ctx.this);
      if (Number.isNaN(t)) return;
      ctx.return(fn(zoned(zone, t), zone, t));
    },
  });
  proxy("Date.prototype.toString", stringer((z, zone, t) => `${dateString(z)} ${timeString(z, zone, t)}`));
  proxy("Date.prototype.toTimeString", stringer((z, zone, t) => timeString(z, zone, t)));
  proxy("Date.prototype.toDateString", stringer((z) => dateString(z)));
  // new Date(y, m, d, ...) reads its fields as local time; Date() is the local string for now.
  proxy("Date", {
    construct(ctx) {
      if (ctx.args.length < 2) return;
      const zone = probeZone();
      if (!zone) return;
      const fields = Array.prototype.map.call(ctx.args, Number);
      const t = fromZoned(zone, fields);
      ctx.args.length = 1;
      ctx.args[0] = t;
      ctx.return(ctx.call());
    },
    apply(ctx) {
      const zone = probeZone();
      if (!zone) return;
      const t = Date.now();
      const z = zoned(zone, t);
      ctx.return(`${dateString(z)} ${timeString(z, zone, t)}`);
    },
  });
  if (win.Temporal?.Now?.timeZoneId) proxy("Temporal.Now.timeZoneId", { apply: (ctx) => void (probeZone() && ctx.return(tz)) });
  void safe;
}

// ---------------------------------------------------------------------------------- DOM font probes

// Font enumeration measures a short string in each candidate font with a generic fallback
// ("'Calibri', monospace") and calls the font installed when the width differs from the fallback
// alone. FingerprintJS, AmIUnique and the commercial scripts all do it this way, inside a hidden
// element or iframe. Hiding fonts with @font-face doesn't work (tested: Chrome falls back to the
// installed face when an author face with the same name fails to load), so the measurement is
// answered instead: once a document starts cycling through font families, a text-only probe
// element whose first family is an installed (not web-loaded) font reports the size its text has
// in the fallback alone, measured in the shell where the page can't watch. Every shield user
// then has the same font list: none beyond the generics.
function installFontProbes(win, client, shield, attribution, N, webFonts, safe, proxy) {
  const doc = win.document;
  let probing = false;
  const tried = new Set();
  const noteFamilies = (value) => {
    if (probing) return;
    for (const f of families(value)) if (!GENERIC_FAMILIES.has(f)) tried.add(f);
    if (tried.size >= 12) {
      probing = true;
      attribution.touch("fonts");
      shield.report("font probing", attribution.caller().url, `${tried.size} families`);
    }
  };
  // Where the engine keeps style.fontFamily on the prototype (Firefox), its setter is watched.
  // Chrome makes the CSS properties own accessors of each style object, out of any prototype's
  // reach, so there the measurements below notice the families instead.
  for (const owner of ["CSSStyleProperties", "CSS2Properties", "CSSStyleDeclaration"]) {
    if (!win[owner] || !Object.getOwnPropertyDescriptor(win[owner].prototype, "fontFamily")?.set) continue;
    safe("fontFamily setter", () =>
      client.Trap(`${owner}.prototype.fontFamily`, {
        set(ctx, v) {
          noteFamilies(v);
          ctx.set(v);
        },
      }),
    );
    break;
  }
  proxy("CSSStyleDeclaration.prototype.setProperty", {
    apply(ctx) {
      if (String(ctx.args[0]).toLowerCase() === "font-family") noteFamilies(ctx.args[1]);
      else if (String(ctx.args[0]).toLowerCase() === "font") noteFamilies(String(ctx.args[1]).replace(/^.*?\d[\w.%]*\s*(\/\s*\S+\s*)?/, ""));
    },
  });
  proxy("Element.prototype.setAttribute", {
    apply(ctx) {
      if (!probing && String(ctx.args[0]).toLowerCase() === "style") {
        const m = /font-family\s*:\s*([^;]+)/i.exec(String(ctx.args[1]));
        if (m) noteFamilies(m[1]);
      }
    },
  });

  // The shell-side twin a probe is measured in.
  let twin = null;
  const shellTwin = () => {
    if (twin?.isConnected) return twin;
    twin = document.createElement("span");
    twin.setAttribute("aria-hidden", "true");
    twin.style.cssText = "position:absolute!important;left:-99999px!important;top:0!important;visibility:hidden!important;pointer-events:none!important;contain:style!important;margin:0!important;padding:0!important;border:0!important";
    document.documentElement.append(twin);
    return twin;
  };
  const COPY = ["font-size", "font-style", "font-weight", "font-stretch", "font-variant", "font-feature-settings", "font-kerning", "letter-spacing", "word-spacing", "line-height", "text-transform", "white-space", "text-rendering", "font-optical-sizing", "font-synthesis"];
  /** The probe's size with installed fonts dropped, or null if `el` isn't a font probe. */
  const fallbackSize = (el) => {
    if (!(el instanceof win.HTMLElement)) return null;
    try {
      if (N.childElementCount.call(el) !== 0) return null;
      const text = N.textContent.call(el);
      if (!text || text.length > 200) return null;
      const cs = N.getComputedStyle.call(win, el);
      const fams = families(cs.fontFamily);
      const web = webFonts();
      if (!fams.length || GENERIC_FAMILIES.has(fams[0]) || web.has(fams[0])) return null;
      const kept = fams.filter((f) => GENERIC_FAMILIES.has(f) || web.has(f));
      const t = shellTwin();
      // Generic families resolve per language, so the twin takes the probe document's.
      t.lang = doc.documentElement?.lang || "";
      for (const p of COPY) t.style.setProperty(p, cs.getPropertyValue(p), "important");
      t.style.setProperty("font-family", (kept.length ? kept : ["serif"]).map(quoteFamily).join(","), "important");
      t.style.setProperty("display", cs.display === "block" ? "block" : "inline-block", "important");
      t.textContent = text;
      const r = t.getBoundingClientRect();
      return { width: r.width, height: r.height };
    } catch {
      return null;
    }
  };
  // Before probing is detected, a measured element's inline font-family is noted (one attribute
  // read per measurement, the regex only when it names a font).
  const getAttribute = win.Element.prototype.getAttribute;
  // The classic probe shape answers from the first measurement: one font then one generic
  // fallback ("'Calibri', monospace") on an element with its own inline style.
  const noteMeasured = (el) => {
    try {
      const style = getAttribute.call(el, "style");
      if (style && style.length < 2000) {
        const m = /font-family\s*:\s*([^;]+)/i.exec(style);
        if (m) {
          noteFamilies(m[1]);
          const f = families(m[1]);
          return f.length === 2 && !GENERIC_FAMILIES.has(f[0]) && GENERIC_FAMILIES.has(f[1]);
        }
      }
    } catch {}
    return false;
  };
  const sizeTrap = (path, dim, round) =>
    safe(path, () =>
      client.Trap(path, {
        get(ctx) {
          if (!probing && !noteMeasured(ctx.this) && !probing) return ctx.get();
          const s = fallbackSize(ctx.this);
          return s ? (round ? Math.round(s[dim]) : s[dim]) : ctx.get();
        },
      }),
    );
  // offsetWidth/offsetHeight (FingerprintJS, AmIUnique) and getBoundingClientRect (CreepJS).
  sizeTrap("HTMLElement.prototype.offsetWidth", "width", true);
  sizeTrap("HTMLElement.prototype.offsetHeight", "height", true);
  proxy("Element.prototype.getBoundingClientRect", {
    apply(ctx) {
      if (!probing && !noteMeasured(ctx.this) && !probing) return;
      const s = fallbackSize(ctx.this);
      if (!s) return;
      const r = ctx.call();
      ctx.return(new win.DOMRect(r.x, r.y, s.width, s.height));
    },
  });

  // FontFace with local() sources is the other way to ask whether a font is installed. Local
  // sources are dropped, so a face made only of them fails to load like an absent font would.
  if (win.FontFace) {
    let localFaces = 0;
    proxy("FontFace", {
      construct(ctx) {
        if (typeof ctx.args[1] === "string" && /local\s*\(/i.test(ctx.args[1])) {
          if (++localFaces >= 5) attribution.touch("fonts");
          const kept = splitTop(ctx.args[1], ",").filter((s) => !/^\s*local\s*\(/i.test(s));
          ctx.args[1] = kept.length ? kept.join(",") : 'local("shadow-no-such-font")';
        }
        ctx.return(ctx.call());
      },
    });
  }
  void doc;
}

// ---------------------------------------------------------------------------------- audio

// Audio fingerprinting (Englehardt & Narayanan 2016; FingerprintJS's audio source) renders an
// oscillator through a compressor in an OfflineAudioContext and hashes the samples: the floating-
// point path differs per CPU, OS and browser build. Quantising or adding noise doesn't make users
// identical (a hash over thousands of samples catches any one sample landing on the other side of a
// rounding step), so a render that looks like a probe (an offline context of a few seconds or less
// fed only by oscillators, no decoded audio or media) gets a synthetic signal computed in plain JS
// from the oscillator's settings: the same bytes for every Shadow user. Real offline renders (audio
// editors, decoded files) are untouched. Realtime contexts are forced to 48 kHz, the commonest rate,
// which the browser resamples to the hardware, so a page sees the profile's rate and audio still
// plays correctly.
function installAudio(win, client, P, attribution, N, safe, proxy, trap, shield) {
  if (!win.BaseAudioContext) return;
  const graphs = new WeakMap(); // OfflineAudioContext -> { oscillators: [], media: false }
  const graphOf = (ctx) => {
    if (!(ctx instanceof win.OfflineAudioContext)) return null;
    let g = graphs.get(ctx);
    if (!g) graphs.set(ctx, (g = { oscillators: [], media: false }));
    return g;
  };
  const done = new WeakSet();

  for (const name of ["AudioContext", "webkitAudioContext"]) {
    if (typeof win[name] !== "function") continue;
    proxy(name, {
      construct(ctx) {
        const opts = ctx.args[0];
        if (!opts || typeof opts !== "object" || opts.sampleRate === undefined) ctx.args[0] = { ...(opts && typeof opts === "object" ? opts : {}), sampleRate: P.audio.sampleRate };
        try {
          ctx.return(ctx.call());
        } catch {
          ctx.args[0] = opts;
          ctx.return(ctx.call());
        }
      },
    });
  }
  if (win.AudioContext) {
    trap("AudioContext.prototype.baseLatency", () => (attribution.touch("audio"), P.audio.baseLatency));
    trap("AudioContext.prototype.outputLatency", () => P.audio.outputLatency);
  }
  safe("maxChannelCount", () =>
    client.Trap("AudioDestinationNode.prototype.maxChannelCount", {
      get(ctx) {
        const v = ctx.get();
        try {
          return N.nodeContext.call(ctx.this) instanceof win.AudioContext ? P.audio.maxChannelCount : v;
        } catch {
          return v;
        }
      },
    }),
  );

  const noteOscillator = (audioCtx, node) => {
    const g = graphOf(audioCtx);
    if (g) g.oscillators.push(node);
  };
  const noteMedia = (audioCtx) => {
    const g = graphOf(audioCtx);
    if (g) g.media = true;
  };
  proxy("BaseAudioContext.prototype.createOscillator", {
    apply(ctx) {
      const node = ctx.call();
      noteOscillator(ctx.this, node);
      ctx.return(node);
    },
  });
  // (Named from AudioContext: Proxy patches whichever prototype in the chain owns the method.)
  for (const m of ["createBufferSource", "createMediaElementSource", "createMediaStreamSource", "createConstantSource"])
    if (win.AudioContext && typeof win.AudioContext.prototype[m] === "function") proxy(`AudioContext.prototype.${m}`, { apply: (ctx) => void noteMedia(ctx.this) });
  if (win.OscillatorNode)
    proxy("OscillatorNode", {
      construct(ctx) {
        const node = ctx.call();
        noteOscillator(ctx.args[0], node);
        ctx.return(node);
      },
    });
  for (const ctor of ["AudioBufferSourceNode", "ConstantSourceNode", "MediaElementAudioSourceNode", "MediaStreamAudioSourceNode"])
    if (win[ctor]) proxy(ctor, { construct: (ctx) => void noteMedia(ctx.args[0]) });

  const isProbe = (audioCtx) => {
    const g = graphs.get(audioCtx);
    if (!g || g.media || !g.oscillators.length) return false;
    try {
      return N.offlineLength.call(audioCtx) <= N.contextRate.call(audioCtx) * 5;
    } catch {
      return false;
    }
  };
  // The oscillators' settings, read when rendering starts (pages set them after creating the node).
  const settingsOf = new WeakMap();
  const snapshot = (audioCtx) => {
    const g = graphs.get(audioCtx);
    settingsOf.set(
      audioCtx,
      g.oscillators.map((o) => {
        let type = "sine";
        let freq = 440;
        try {
          type = N.oscType.call(o);
          freq = N.paramValue.call(N.oscFrequency.call(o));
        } catch {}
        return { type, freq };
      }),
    );
  };
  const synthesize = (audioCtx, buffer) => {
    if (!buffer || done.has(buffer)) return buffer;
    done.add(buffer);
    const oscs = settingsOf.get(audioCtx) || [{ type: "triangle", freq: 10000 }];
    try {
      const rate = N.bufferRate.call(buffer);
      const channels = N.bufferChannels.call(buffer);
      for (let c = 0; c < channels; c++) {
        const data = N.channelData.call(buffer, c);
        for (let i = 0; i < data.length; i++) {
          let s = 0;
          for (const { type, freq } of oscs) {
            const phase = (freq * i) / rate;
            const frac = phase - Math.floor(phase);
            s +=
              type === "square" ? (frac < 0.5 ? 1 : -1) : type === "sawtooth" ? 2 * frac - 1 : type === "triangle" ? 1 - 4 * Math.abs(frac - 0.5) : Math.sin(2 * Math.PI * phase);
          }
          // A fixed soft-knee curve where the compressor would be, so the level looks rendered.
          const x = s / oscs.length;
          data[i] = Math.fround(Math.tanh(1.6 * x) * 0.32);
        }
      }
    } catch {}
    shield.report("audio render", attribution.caller().url, "synthetic result");
    return buffer;
  };
  if (win.OfflineAudioContext) {
    proxy("OfflineAudioContext.prototype.startRendering", {
      apply(ctx) {
        if (!isProbe(ctx.this)) return;
        attribution.touch("audio");
        snapshot(ctx.this);
        const audioCtx = ctx.this;
        ctx.return(ctx.call().then((buffer) => synthesize(audioCtx, buffer)));
      },
    });
    // The older event form: the buffer is fixed before any listener can read it.
    if (win.OfflineAudioCompletionEvent)
      safe("renderedBuffer", () =>
        client.Trap("OfflineAudioCompletionEvent.prototype.renderedBuffer", {
          get(ctx) {
            const buffer = ctx.get();
            let target = null;
            try {
              target = N.eventTarget.call(ctx.this);
            } catch {}
            return target && settingsOf.has(target) ? synthesize(target, buffer) : buffer;
          },
        }),
      );
  }
  // Realtime analyser probes (the 2016 variant): flagged scripts get silence.
  if (win.AnalyserNode)
    for (const m of ["getFloatFrequencyData", "getByteFrequencyData", "getFloatTimeDomainData", "getByteTimeDomainData"])
      proxy(`AnalyserNode.prototype.${m}`, {
        apply(ctx) {
          if (!attribution.maybeTracker()) return;
          const arr = ctx.args[0];
          if (!arr || !ArrayBuffer.isView(arr)) return;
          const fill = m === "getFloatFrequencyData" ? -Infinity : m === "getFloatTimeDomainData" ? 0 : m === "getByteTimeDomainData" ? 128 : 0;
          Array.prototype.fill.call(arr, fill);
          ctx.return(undefined);
        },
      });
}
