// The fingerprint shield inside a page's workers (dedicated, shared and blob workers alike).
//
// Fingerprinters compare what a worker sees with what the window sees (CreepJS's workerScope:
// WorkerNavigator's userAgent, platform, hardwareConcurrency, deviceMemory, languages, timezone,
// OffscreenCanvas and WebGL in the worker), because most spoofing only touches the window. tabs.js
// puts this source at the very top of every worker Scramjet starts for a page, ahead of Scramjet's
// own scripts, so the worker reports the same profile as the window.
//
// It runs before Scramjet, so it can't use Scramjet's interceptors: it replaces the getters and
// methods itself, keeping each one's name, length and descriptor shape, and answers
// Function.prototype.toString for them with the native "[native code]" string (Scramjet wraps
// toString again afterwards and reads ours as the native).

function workerShield(cfg) {
  "use strict";
  const g = self;
  const fakes = new WeakMap();
  const nativeToString = Function.prototype.toString;
  const toStringDesc = Object.getOwnPropertyDescriptor(Function.prototype, "toString");
  const fakeToString = {
    toString() {
      if (fakes.has(this)) return fakes.get(this);
      return nativeToString.call(this);
    },
  }.toString;
  fakes.set(fakeToString, "function toString() { [native code] }");
  Object.defineProperty(Function.prototype, "toString", { ...toStringDesc, value: fakeToString });

  const getter = (proto, prop, get) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.get || !d.configurable) return;
    const fn = { get [prop]() { return get.call(this, d.get); } };
    const fake = Object.getOwnPropertyDescriptor(fn, prop).get;
    fakes.set(fake, `function get ${prop}() { [native code] }`);
    Object.defineProperty(proto, prop, { ...d, get: fake });
  };
  const method = (proto, prop, impl) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || typeof d.value !== "function" || !d.configurable) return;
    const real = d.value;
    const fake = { [prop](...args) { return impl.call(this, real, args); } }[prop];
    Object.defineProperty(fake, "length", { value: real.length });
    fakes.set(fake, `function ${prop}() { [native code] }`);
    Object.defineProperty(proto, prop, { ...d, value: fake });
  };

  const P = cfg.profile;
  const RealDateTimeFormat = Intl.DateTimeFormat;
  const N = g.WorkerNavigator && g.WorkerNavigator.prototype;
  const nav = { userAgent: P.userAgent, appVersion: P.appVersion, platform: P.platform, language: P.language, hardwareConcurrency: P.hardwareConcurrency, deviceMemory: P.deviceMemory };
  for (const k in nav) getter(N, k, () => nav[k]);
  const languages = Object.freeze(P.languages.slice());
  getter(N, "languages", () => languages);
  if (P.uaData && g.NavigatorUAData) {
    const U = P.uaData;
    const UP = g.NavigatorUAData.prototype;
    getter(UP, "platform", () => U.platform);
    getter(UP, "mobile", () => U.mobile);
    method(UP, "getHighEntropyValues", function (real, args) {
      return real.apply(this, args).then((v) => {
        for (const k of ["platform", "mobile", "platformVersion", "architecture", "bitness", "model", "wow64"]) if (k in v) v[k] = U[k];
        if ("formFactors" in v) v.formFactors = U.formFactors.slice();
        return v;
      });
    });
  }
  if (g.NetworkInformation) for (const k in P.connection) getter(g.NetworkInformation.prototype, k, () => P.connection[k]);

  // Locale (always) and timezone (only in "egress" mode: in "smart" mode the window's own code
  // gets the real zone too, and the two have to agree).
  const tz = cfg.timezone;
  const withLocale = (args, at, optsAt, zone) => {
    if (args[at] === undefined) args[at] = P.language;
    if (zone) {
      const o = args[optsAt];
      if (o == null) args[optsAt] = { timeZone: zone };
      else if (typeof o === "object" && o.timeZone === undefined) args[optsAt] = Object.assign({}, o, { timeZone: zone });
    }
    return args;
  };
  for (const name of ["DateTimeFormat", "NumberFormat", "Collator", "PluralRules", "RelativeTimeFormat", "ListFormat", "DisplayNames", "Segmenter"]) {
    const Real = Intl[name];
    if (typeof Real !== "function") continue;
    const zone = name === "DateTimeFormat" ? tz : null;
    const Fake = new Proxy(Real, {
      construct: (t, args, nt) => Reflect.construct(t, withLocale(args, 0, 1, zone), nt === Fake ? t : nt),
      apply: (t, self_, args) => Reflect.apply(t, self_, withLocale(args, 0, 1, zone)),
    });
    fakes.set(Fake, `function ${name}() { [native code] }`);
    Object.defineProperty(Intl, name, { ...Object.getOwnPropertyDescriptor(Intl, name), value: Fake });
    try {
      Object.defineProperty(Real.prototype, "constructor", { ...Object.getOwnPropertyDescriptor(Real.prototype, "constructor"), value: Fake });
    } catch {}
  }
  for (const [proto, m, zoned] of [[Date.prototype, "toLocaleString", true], [Date.prototype, "toLocaleDateString", true], [Date.prototype, "toLocaleTimeString", true], [Number.prototype, "toLocaleString", false]])
    method(proto, m, function (real, args) {
      return real.apply(this, withLocale(args, 0, 1, zoned ? tz : null));
    });
  if (tz) {
    const fmt = new RealDateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    const offset = (t) => {
      const p = {};
      for (const x of fmt.formatToParts(t)) p[x.type] = x.value;
      return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(t / 1000) * 1000) / 60000);
    };
    method(Date.prototype, "getTimezoneOffset", function (real, args) {
      const t = this.getTime();
      return Number.isNaN(t) ? real.apply(this, args) : -offset(t);
    });
  }

  // Canvas in workers: read-back of text or WebGL drawings is the probe, and an OffscreenCanvas is
  // never on screen, so it gets the blank result the window gives a hidden canvas.
  if (g.OffscreenCanvas) {
    const marked = new WeakSet();
    const OP = g.OffscreenCanvas.prototype;
    method(OP, "getContext", function (real, args) {
      if (/webgl/i.test(String(args[0]))) marked.add(this);
      return real.apply(this, args);
    });
    const C2 = g.OffscreenCanvasRenderingContext2D && g.OffscreenCanvasRenderingContext2D.prototype;
    const canvasOf = C2 && Object.getOwnPropertyDescriptor(C2, "canvas").get;
    for (const m of ["fillText", "strokeText"])
      method(C2, m, function (real, args) {
        marked.add(canvasOf.call(this));
        return real.apply(this, args);
      });
    method(C2, "getImageData", function (real, args) {
      if (!marked.has(canvasOf.call(this))) return real.apply(this, args);
      return new ImageData(Math.abs(args[2] | 0) || 1, Math.abs(args[3] | 0) || 1);
    });
    method(OP, "convertToBlob", function (real, args) {
      if (!marked.has(this)) return real.apply(this, args);
      return real.apply(new OffscreenCanvas(this.width, this.height), args);
    });
  }
  const G = P.gl;
  for (const cls of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
    if (!g[cls]) continue;
    const allowed = new Set((cls === "WebGL2RenderingContext" ? G.ext2 : G.ext1).map((e) => e.toLowerCase()));
    const proto = g[cls].prototype;
    method(proto, "getParameter", function (real, args) {
      const p = args[0];
      if (p === 0x9245) return G.vendor;
      if (p === 0x9246) return G.renderer;
      const v = real.apply(this, args);
      const lim = G.limits[p];
      if (typeof v === "number" && lim !== undefined) return lim < 0 ? Math.max(v, lim) : Math.min(v, lim);
      const r = G.ranges[p];
      if (r && v && v.length === 2) return new v.constructor([Math.min(v[0], r[0]), Math.min(v[1], r[1])]);
      return v;
    });
    method(proto, "getSupportedExtensions", function (real, args) {
      const v = real.apply(this, args);
      return v ? v.filter((e) => allowed.has(e.toLowerCase())) : v;
    });
    method(proto, "getExtension", function (real, args) {
      return allowed.has(String(args[0]).toLowerCase()) ? real.apply(this, args) : null;
    });
  }
  if (g.GPUAdapterInfo) for (const k in P.gpuAdapter) getter(g.GPUAdapterInfo.prototype, k, () => P.gpuAdapter[k]);
  if (g.PermissionStatus) {
    const nameOf = Object.getOwnPropertyDescriptor(g.PermissionStatus.prototype, "name");
    getter(g.PermissionStatus.prototype, "state", function () {
      let n = "";
      try {
        n = nameOf.get.call(this);
      } catch {}
      return P.permissions[n] || "prompt";
    });
  }
  if (g.StorageManager)
    method(g.StorageManager.prototype, "estimate", function (real, args) {
      return real.apply(this, args).then((v) => Object.assign(v, { quota: P.storageQuota, usage: 0 }));
    });
}

/** Source to put first in a worker: `profile` from fp-profile.js, `timezone` or null for the real one. */
export function workerPreamble(profile, { timezone = null } = {}) {
  const cfg = {
    timezone,
    profile: {
      userAgent: profile.userAgent,
      appVersion: profile.appVersion,
      platform: profile.platform,
      language: profile.language,
      languages: profile.languages,
      hardwareConcurrency: profile.hardwareConcurrency,
      deviceMemory: profile.deviceMemory,
      uaData: profile.uaData,
      connection: profile.connection,
      gl: profile.gl,
      gpuAdapter: profile.gpuAdapter,
      permissions: profile.permissions,
      storageQuota: profile.storageQuota,
    },
  };
  return `;(${workerShield})(${JSON.stringify(cfg)});`;
}
