// STomp (Fracital/powerMouse) as the engine for Roblox's sites; Scramjet shows everything else.
// HUMAN's (PerimeterX) press-and-hold challenge on Roblox's login works under STomp and crashes
// under Scramjet's rewriter. The server side (paths, file names, which hosts) is
// src/server/stomp.mjs; it hands this page its layout in /v1/api/config as `stomp`.
//
// Set up as STomp's own demo is, which is where the challenge was seen working: STomp's service
// worker in its own directory (its scope, apart from Shadow's at /), the epoxy build STomp pins in
// STomp's transport worker over Shadow's wisp relay, the xor codec with a per-controller key, and
// dialing (each document written into a fresh frame of STomp's call page) where the browser has
// the Navigation API. Server env SHADOW_STOMP_DIAL=0 shows tabs the classic way instead.

const DEFAULT_HOSTS = ["roblox.com", "ro.blox.com"];
let hosts = DEFAULT_HOSTS;
let enabled = true;

/** Whether `url` is shown through STomp (an http(s) URL on one of its hosts or their subdomains). */
export function isStompUrl(url) {
  if (!enabled) return false;
  let host;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return hosts.some((h) => host === h || host.endsWith("." + h));
}

/** Takes the server's settings (host list, off switch) before the first routing decision. */
export function applyStompConfig(config) {
  if (!config || typeof config !== "object") return;
  if (config.off === true) enabled = false;
  if (Array.isArray(config.hosts) && config.hosts.every((h) => typeof h === "string" && /^[a-z0-9.-]+$/i.test(h)) && config.hosts.length)
    hosts = config.hosts.map((h) => h.toLowerCase());
}

export class StompEngine {
  /**
   * @param {{ wisp: () => string, onNavigate: (info, frame) => void, onOpen: (url, frame) => void, config?: object }} host
   */
  constructor(host) {
    this.host = host;
    this.controller = null;
    this.dial = false;
  }

  /** Boots STomp once; the next call retries after a failure. */
  ready() {
    this.booting ??= this.#boot().catch((error) => {
      this.booting = null;
      throw error;
    });
    return this.booting;
  }

  async #boot() {
    let cfg = this.host.config;
    if (!cfg) {
      try {
        cfg = (await fetch("/v1/api/config", { cache: "no-store" }).then((r) => r.json())).stomp;
      } catch {}
    }
    cfg ??= {};
    applyStompConfig(cfg);
    if (!enabled) throw new Error("STomp is turned off on this server.");
    const name = (value, fallback) => (typeof value === "string" && /^[a-z0-9]+\.[a-z]+$/i.test(value) ? value : fallback);
    const dir = typeof cfg.dir === "string" && /^\/[a-z0-9]+\/$/.test(cfg.dir) ? cfg.dir : "/stomp/";
    const assets = {};
    for (const [key, value] of Object.entries(cfg.assets ?? {})) if (name(value)) assets[key] = value;

    const { StompController } = await import(dir + name(cfg.controller, "controller.mjs"));
    // As STomp's demo registers it: its own scope, never served from the HTTP cache, and an
    // update asked for at once so a worker from before a deploy doesn't stay in charge.
    const registration = navigator.serviceWorker
      .register(dir + (assets.serviceWorker ?? "serviceWorker.js"), { scope: dir, updateViaCache: "none" })
      .then((made) => {
        if (made.active && !made.installing && !made.waiting) made.update().catch(() => {});
        return made;
      });
    this.dial = cfg.dial !== false && "navigation" in globalThis && "NavigateEvent" in globalThis;
    const controller = new StompController({
      serviceworker: registration,
      transport: {
        module: new URL(dir + name(cfg.transport, "epoxy.mjs"), location.href).href,
        options: [{ wisp: this.host.wisp() }],
      },
      directory: dir,
      assets,
      ...(typeof cfg.error === "string" && /^\$[a-z0-9]+$/i.test(cfg.error) && { names: { error: cfg.error } }),
      codec: "xor",
      cache: true,
      ...(this.dial && { dialing: true }),
      onNavigate: (info, frame) => this.host.onNavigate(info, frame),
      onOpen: (url, frame) => this.host.onOpen(url, frame),
    });
    await controller.wait();
    this.StompController = StompController;
    this.controller = controller;
  }

  /** A STomp frame on `iframe`. */
  createFrame(iframe) {
    return this.controller.createFrame(iframe);
  }

  /** Shows `url` in `frame`: dialed (a fresh call-page frame per document) or navigated. */
  go(frame, url, key) {
    if (this.dial) {
      return this.StompController.justCallStomp(frame, url, { key }).catch((error) => {
        // This browser won't dial after all: classic frames from now on.
        if (error?.name !== "NotSupportedError") throw error;
        this.dial = false;
        return frame.go(url);
      });
    }
    return frame.go(url);
  }

  /** A frame whose tab left STomp or closed: stop whatever it still loads. */
  dropFrame(frame) {
    try {
      frame.stop?.();
    } catch {}
  }
}
