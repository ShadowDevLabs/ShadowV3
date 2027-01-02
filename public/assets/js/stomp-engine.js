// STomp (Fracital/powerMouse) as the engine for Roblox's sites; Scramjet shows everything else.
// HUMAN's (PerimeterX) press-and-hold challenge on Roblox's login works under STomp and crashes
// under Scramjet's rewriter. The server side (paths, file names, which hosts) is
// src/server/stomp.mjs; it hands this page its layout in /v1/api/config as `stomp`.
//
// Set up as STomp's own demo is, which is where the challenge was seen working, except for the
// service worker: STomp's runs inside Shadow's (public/sw.js), one worker for the origin, given
// the requests in STomp's directory. Then the epoxy build STomp pins (inside Shadow's own transport,
// src/client/stomp-transport.js, which has a part in Roblox's game joins) in STomp's transport worker over Shadow's wisp relay, the xor codec with a per-controller key, and
// dialing (each document written into a fresh frame of STomp's call page) where the browser has
// the Navigation API. Server env SHADOW_STOMP_DIAL=0 shows tabs the classic way instead.
// Roblox's player is always shown the classic way: it needs SharedArrayBuffer, so an isolated
// document, which STomp makes with a response header that a dialed document doesn't have. So are the
// roblox.com pages that get a process of their own (roblox-isolate.js).

import { guestSource } from "./stomp-guest.js";
import { canIsolate, isolatedPage } from "./roblox-isolate.js";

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

/** Whether `url` is Roblox's web player. */
export function isPlayerUrl(url) {
  try {
    return new URL(url).hostname === "play.roblox.com";
  } catch {
    return false;
  }
}

/** Takes the server's settings (host list, off switch) before the first routing decision. */
export function applyStompConfig(config) {
  if (!config || typeof config !== "object") return;
  if (config.off === true) enabled = false;
  if (Array.isArray(config.hosts) && config.hosts.every((h) => typeof h === "string" && /^[a-z0-9.-]+$/i.test(h)) && config.hosts.length)
    hosts = config.hosts.map((h) => h.toLowerCase());
}

/**
 * Shadow's per-document hooks in STomp's realms. STomp runs host code in every proxied realm (the
 * page, nested frames, the about:blank children HUMAN writes into, popups) at two points: `pre`,
 * before STomp installs its own hooks, and `post`, after them and before the page's first script
 * (init.hooks). That code travels as text, so it calls back into the shell: in `pre` the realm's
 * `top` is still the real one, which is this shell (same origin), and the function found there is
 * kept on the realm under a one-off name until `post` takes it back and deletes it, before any of
 * the page's code runs. The shell's function name is random per load and not enumerable.
 * In an isolated document the shell is out of reach: stomp-guest.js's code runs there instead, and its
 * port comes to `onGuest`.
 */
function realmBridge(onRealm, onGuest) {
  const hex = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `_${hex()}`;
  const stash = `_${hex()}`;
  Object.defineProperty(window, key, {
    configurable: true,
    enumerable: false,
    writable: false,
    value: (phase, ctx) => {
      try {
        onRealm(phase, ctx);
      } catch (e) {
        console.error(`[stomp] Shadow's ${phase} hook failed`, e);
      }
    },
  });
  const mark = `_${hex()}`;
  window.addEventListener("message", ({ data, origin, ports, source }) => {
    if (origin === location.origin && typeof data?.[mark] === "string" && ports[0]) onGuest?.(data[mark], ports[0], source);
  });
  const guest = guestSource(mark, `_${hex()}`);
  const k = JSON.stringify(key);
  const s = JSON.stringify(stash);
  return {
    init: {
      pre: { source: `try{var w=stomp.window,f;try{f=w.top[${k}]}catch(e){${guest.pre}}if(typeof f==="function"){w[${s}]=f;f("pre",stomp)}}catch(e){}` },
      post: { source: `try{var w=stomp.window,f=w[${s}];delete w[${s}];if(typeof f==="function")f("post",stomp);else{${guest.post}}}catch(e){console.error("[shadow]",e)}` },
    },
  };
}

export class StompEngine {
  /**
   * @param {{ wisp: () => string, onNavigate: (info, frame) => void, onOpen: (url, frame) => void, config?: object,
   *   onRealm?: (phase: "pre" | "post", ctx: object) => void, onRequest?: (info) => void, userAgent?: () => string | null,
   *   join?: () => { desktop: boolean, places: string[], relay: string | null }, isolate?: () => boolean, onGuest?: (url, port: MessagePort, source) => void, onJoinReport?: (message) => void }} host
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
    // Shadow's worker, which has STomp's in it (the shell registered it before any proxying).
    // A build before that registered STomp's own in its directory: it goes, or it would keep
    // answering that directory's requests in place of Shadow's.
    const own = new URL(dir, location.href).href;
    for (const old of await navigator.serviceWorker.getRegistrations().catch(() => [])) if (old.scope === own) await old.unregister().catch(() => {});
    const registration = navigator.serviceWorker.ready;
    this.dial = cfg.dial !== false && "navigation" in globalThis && "NavigateEvent" in globalThis;
    this.isolating = this.wantsIsolation();
    const userAgent = this.host.userAgent?.();
    // The transport's threads and this page talk over one channel, its name random per load.
    const channel = `_${crypto.randomUUID()}`;
    this.channel = new BroadcastChannel(channel);
    this.channel.onmessage = ({ data }) => {
      if (data?.simulated) this.simulate(this.network);
      else this.host.onJoinReport?.(data);
    };
    this.descriptor = () => ({
      module: new URL(dir + name(cfg.transport, "transport.mjs"), location.href).href,
      options: [{ wisp: this.host.wisp(), ...(this.host.join && { shadow: { channel, wisp: this.host.wisp(), isolate: this.isolating, ...this.host.join() } }) }],
    });
    const controller = new StompController({
      serviceworker: registration,
      transport: this.descriptor(),
      directory: dir,
      assets,
      ...(typeof cfg.error === "string" && /^\$[a-z0-9]+$/i.test(cfg.error) && { names: { error: cfg.error } }),
      codec: "xor",
      cache: true,
      ...(this.dial && { dialing: true }),
      onNavigate: (info, frame) => this.host.onNavigate(info, frame),
      onOpen: (url, frame) => this.host.onOpen(url, frame),
      ...(this.host.onRealm && { hooks: realmBridge(this.host.onRealm, this.host.onGuest) }),
      ...(this.host.onRequest && { onRequest: (info) => this.host.onRequest(info) }),
      // Shadow's user-agent setting (the site's own, else the global one). STomp takes one per
      // controller, so a change applies from the next shell load.
      ...(typeof userAgent === "string" && userAgent && { userAgent }),
    });
    // A worker that couldn't load STomp's part never answers the handshake: give up, and Roblox
    // goes through Scramjet (tabs.js loadStomp).
    let timer;
    await Promise.race([
      controller.wait(),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("STomp's service worker didn't answer")), 15000))),
    ]).finally(() => clearTimeout(timer));
    this.StompController = StompController;
    this.controller = controller;
  }

  /** Whether browsing pages get a process of their own now (the host may need to reach into them). */
  wantsIsolation() {
    return canIsolate() && (this.host.isolate?.() ?? true);
  }

  /** Before a page is shown: what the host wants may have changed. */
  async updateIsolation() {
    await this.ready();
    const wanted = this.wantsIsolation();
    if (wanted === this.isolating) return;
    this.isolating = wanted;
    await this.updateJoin();
  }

  /** The hardware simulator's network and memory limit (src/client/slow-network.js), for every thread. */
  simulate(network) {
    this.network = network;
    if (network) this.channel?.postMessage({ sim: network });
  }

  /** The join settings (`host.join`) changed: a fresh transport with them, before the next request. */
  async updateJoin() {
    if (!this.booting) return;
    await this.booting;
    if (this.controller.transportHost === "worker") return this.controller.setTransport(this.descriptor());
    // STomp had to run the transport in this page, and then takes an instance.
    const { module, options } = this.descriptor();
    const { default: Transport } = await import(module);
    await this.controller.setTransport(new Transport(...options));
  }

  /**
   * GET `url` as the account signed in through STomp: its cookies, its transport, in this browser.
   * Resolves with a Response.
   */
  async fetch(url, headers = []) {
    await this.ready();
    const { cookies, transport } = this.controller;
    const cookie = await cookies.get(url);
    if (!transport.ready) await transport.init();
    const res = await transport.request(new URL(url), "GET", null, [
      ["user-agent", this.host.userAgent?.() || navigator.userAgent],
      ["accept-language", navigator.languages.join(",")],
      ...headers,
      ...(cookie ? [["cookie", cookie]] : []),
    ]);
    const set = res.headers.filter(([name]) => name.toLowerCase() === "set-cookie").map(([, value]) => value);
    if (set.length) await cookies.set(url, set);
    const type = res.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1];
    return new Response(res.body, { status: res.status, headers: type ? { "content-type": type } : {} });
  }

  /** A STomp frame on `iframe`. */
  createFrame(iframe) {
    return this.controller.createFrame(iframe);
  }

  /** Whether `url` is dialed. A frame stays what it was first: another kind of page takes a new one. */
  dials(url) {
    return this.dial && !isPlayerUrl(url) && !(this.isolating && isolatedPage(url));
  }

  /** Shows `url` in `frame`: dialed (a fresh call-page frame per document) or navigated. */
  go(frame, url, key) {
    if (this.dials(url)) {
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
