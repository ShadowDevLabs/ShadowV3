// Keeps proxied pages from learning the user's real network, and (opt-in) reports anything that
// still gets out.
//
// WebRTC: a page can ask a STUN server for the browser's public address and read it back from the
// ICE candidates, behind Shadow's proxy. Sites that compare it with the address their requests came
// from (bot checks like Roblox's HUMAN captcha) see two networks. With the guard on, peer
// connections gather relay (TURN) candidates only, so the page never sees a host or STUN address.
//
// Debug (tabs.debugLeaks = true in the console, or the "debug-leaks" setting): logs every resource
// a proxied page loaded from anywhere but Shadow, every ICE candidate, and Shadow's own direct CDN
// fetches, under "[leak]". tabs.leakReport() prints a table of everything seen.

const NAME = Object.getOwnPropertyDescriptor(PerformanceEntry.prototype, "name").get;
const INITIATOR = Object.getOwnPropertyDescriptor(PerformanceResourceTiming.prototype, "initiatorType").get;

export const leaks = [];

export function noteLeak(kind, url, detail = "") {
  const entry = { time: new Date().toISOString().slice(11, 23), kind, url: String(url).slice(0, 300), detail };
  leaks.push(entry);
  if (leaks.length > 2000) leaks.shift();
  console.warn(`[leak] ${kind}: ${entry.url}${detail ? ` (${detail})` : ""}`);
}

/** WebRTC limited to relay candidates in a proxied document. `client`: its Scramjet client. */
export function guardWebRtc(win, client, { debug = false, page = "" } = {}) {
  const relayOnly = (config) => ({ ...(config && typeof config === "object" ? config : {}), iceTransportPolicy: "relay" });
  const watch = (pc) => {
    if (!debug || !pc?.addEventListener) return pc;
    pc.addEventListener("icecandidate", (e) => {
      if (e.candidate?.candidate) noteLeak("webrtc candidate", page, e.candidate.candidate);
    });
    return pc;
  };
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    if (typeof win[name] !== "function") continue;
    if (client?.Proxy) {
      client.Proxy(name, {
        construct(ctx) {
          ctx.args[0] = relayOnly(ctx.args[0]);
          ctx.return(watch(ctx.call()));
        },
      });
    }
  }
  if (client?.Proxy && typeof win.RTCPeerConnection === "function") {
    client.Proxy("RTCPeerConnection.prototype.setConfiguration", {
      apply(ctx) {
        ctx.args[0] = relayOnly(ctx.args[0]);
      },
    });
  }
}

/** Debug: reports resources a proxied document fetched without going through Shadow. Polls the
 * document's resource timeline with the shell's own (unwrapped) Performance methods, since the
 * page's PerformanceObserver is Scramjet's and its entry names are already un-rewritten. */
const ENTRIES = Performance.prototype.getEntriesByType;
export function watchResources(win, _client, page) {
  const own = location.origin;
  const seen = new Set();
  let index = 0;
  const check = (entry) => {
    let url;
    try {
      url = NAME.call(entry);
    } catch {
      return;
    }
    if (!/^https?:/i.test(url) || seen.has(url)) return;
    let origin;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    if (origin === own) return;
    seen.add(url);
    let initiator = "";
    try {
      initiator = INITIATOR.call(entry);
    } catch {}
    noteLeak("direct request", url, `${initiator || "resource"} from ${page}`);
  };
  const poll = () => {
    let list;
    try {
      if (win.closed) return clearInterval(timer);
      list = ENTRIES.call(win.performance, "resource");
    } catch (e) {
      clearInterval(timer);
      return console.warn("[leak] resource watch stopped", e);
    }
    for (; index < list.length; index++) check(list[index]);
  };
  const timer = setInterval(poll, 1000);
  poll();
}

/** Dev only (setting "debug-human", or tabs.debugHuman = true then reload the tab): logs what a
 * proxied page sends to HUMAN (PerimeterX) and other bot checks, as the page sees it (un-rewritten
 * URLs, raw bodies with a base64 decode attempt), plus their responses and the page's uncaught
 * errors with stacks. Entries go to the shell console as "[human]" and to tabs.humanLog;
 * copy(JSON.stringify(tabs.humanLog)) to export. Run once in native Chrome devtools with the same
 * filter to diff the two. */
export const humanLog = [];
const BOT = /px-cloud|px-cdn|perimeterx|pxchk|PXbf8|\/px\/|captcha|arkose|funcaptcha|challenge|hcaptcha|rotating-client|auth\.roblox\.com\/v\d\/login|account-security-service|hba-service/i;
// Login bodies carry the password: never log it (or other secrets) in the clear.
const SECRET = /pass(word)?|secret|token|otp|code|cvalue/i;
const redact = (text) => {
  if (typeof text !== "string" || !text) return text;
  try {
    const json = JSON.parse(text);
    if (json && typeof json === "object") return JSON.stringify(json, (k, v) => (k && SECRET.test(k) && typeof v === "string" ? `<redacted ${v.length}>` : v));
  } catch {}
  return text.replace(/((?:^|&)[^=&]*(?:pass|secret|token|otp)[^=&]*=)[^&]*/gi, "$1<redacted>");
};
/** One "[human]" entry (STomp tabs: its request reports, tabs.js). */
export function noteHuman(page, kind, data) {
  const e = { t: Math.round(performance.now()), page, kind, ...data };
  humanLog.push(e);
  if (humanLog.length > 3000) humanLog.shift();
  console.log("[human]", kind, data);
}
export const isBotUrl = (url) => BOT.test(String(url));

/** `client` null (a STomp document): only the window listeners, nothing of the page's wrapped. */
export function watchHuman(win, client, page = "") {
  const note = (kind, data) => noteHuman(page, kind, data);
  const listen = () => {
    win.addEventListener("error", (e) => note("error", { message: e.message, source: e.filename, line: e.lineno, col: e.colno, stack: e.error?.stack }), true);
    win.addEventListener("unhandledrejection", (e) => note("rejection", { reason: String(e.reason), stack: e.reason?.stack }));
    win.addEventListener("message", (e) => {
      try {
        const s = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
        if (s && BOT.test(s + e.origin)) note("message", { origin: e.origin, data: s.slice(0, 2000) });
      } catch {}
    });
  };
  const decode = (body) => {
    if (typeof body !== "string") return undefined;
    const out = {};
    try {
      for (const [k, v] of new URLSearchParams(body)) {
        let d;
        try {
          d = atob(decodeURIComponent(v));
        } catch {}
        out[k] = d && /^[\x09\x0a\x0d\x20-\x7e]*$/.test(d.slice(0, 200)) ? { raw: v, b64: d } : v;
      }
    } catch {}
    return out;
  };
  const bodyText = (b) => redact(typeof b === "string" ? b : b instanceof win.URLSearchParams ? String(b) : b == null ? "" : `[${b.constructor?.name}]`);
  if (!client?.Proxy) return listen();
  client.Proxy("fetch", {
    apply(ctx) {
      const [input, init] = ctx.args;
      const url = String(input?.url ?? input);
      if (!BOT.test(url)) return;
      const body = bodyText(init?.body);
      note("fetch", { url, method: init?.method ?? "GET", body, decoded: decode(body) });
      const p = ctx.call();
      Promise.resolve(p).then((r) => r.clone().text().then((text) => note("fetch response", { url, status: r.status, challenge: { id: r.headers.get("rblx-challenge-id"), type: r.headers.get("rblx-challenge-type"), metadata: r.headers.get("rblx-challenge-metadata") }, text: redact(text).slice(0, 4000) }))).catch((e) => note("fetch error", { url, error: String(e) }));
      ctx.return(p);
    },
  });
  const xhrRequests = new WeakMap();
  client.Proxy("XMLHttpRequest.prototype.open", {
    apply(ctx) {
      const x = ctx.this;
      const info = { method: ctx.args[0], url: String(ctx.args[1]) };
      const result = ctx.call();
      xhrRequests.get(x)?.listeners?.abort();
      xhrRequests.set(x, info);
      ctx.return(result);
    },
  });
  client.Proxy("XMLHttpRequest.prototype.send", {
    apply(ctx) {
      const x = ctx.this;
      const info = xhrRequests.get(x);
      if (!info || !BOT.test(info.url) || info.listeners) return;
      const listeners = new win.AbortController();
      info.listeners = listeners;
      const start = performance.now();
      const finish = (event) => {
        listeners.abort();
        delete info.listeners;
        let challenge;
        try {
          challenge = { id: x.getResponseHeader("rblx-challenge-id"), type: x.getResponseHeader("rblx-challenge-type"), metadata: x.getResponseHeader("rblx-challenge-metadata") };
        } catch {}
        let text;
        try {
          text = (x.responseType === "" || x.responseType === "text") ? redact(x.responseText).slice(0, 4000) : `[${x.responseType}]`;
        } catch {}
        note("xhr response", { url: info.url, status: x.status, how: event.type, ms: Math.round(performance.now() - start), timeout: x.timeout, withCredentials: x.withCredentials, readyState: x.readyState, challenge, text });
      };
      for (const type of ["load", "error", "timeout", "abort"]) {
        x.addEventListener(type, finish, { signal: listeners.signal });
      }
      try {
        note("xhr", { method: info.method, url: info.url, body: bodyText(ctx.args[0]) });
        ctx.return(ctx.call());
      } catch (error) {
        listeners.abort();
        delete info.listeners;
        throw error;
      }
    },
  });
  client.Proxy("Navigator.prototype.sendBeacon", {
    apply(ctx) {
      const url = String(ctx.args[0]);
      if (BOT.test(url)) note("beacon", { url, body: bodyText(ctx.args[1]), decoded: decode(bodyText(ctx.args[1])) });
    },
  });
  listen();
}


/**
 * Bot checks (HUMAN on Roblox) report their own script errors with the failing script's URL. Under
 * the proxy that URL is Shadow's (host, prefix, encoded path) and gives the proxy away. Rewrite
 * proxied URLs in what's sent to those hosts back to the real ones. `unrewrite(url)` -> real URL.
 */
const REPORT_HOSTS = /(^|\.)(px-cloud\.net|px-cdn\.net|perimeterx\.net|pxchk\.net|px-client\.net|humansecurity\.com)$/i;
export function scrubBotReports(win, client, unrewrite) {
  if (!client?.Proxy || typeof unrewrite !== "function") return;
  const origin = location.origin;
  const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A proxied URL as it appears in text: possibly JSON- or URL-encoded.
  const PROXIED = new RegExp(escaped + "/[^\\s\"'<>)]+", "g");
  const scrub = (text) => {
    if (typeof text !== "string" || !text.includes(origin.slice(8))) return text;
    let out = text.replace(PROXIED, (u) => {
      try {
        return unrewrite(u) || u;
      } catch {
        return u;
      }
    });
    // Any mention left (encoded, or not a full URL) becomes the page's own host.
    return out.split(origin).join("https://" + (win.location?.host ?? ""));
  };
  const toBot = (url) => {
    try {
      return REPORT_HOSTS.test(new URL(String(url), win.location.href).hostname);
    } catch {
      return false;
    }
  };
  const urls = new WeakMap();
  client.Proxy("XMLHttpRequest.prototype.open", {
    apply(ctx) {
      urls.set(ctx.this, String(ctx.args[1]));
    },
  });
  client.Proxy("XMLHttpRequest.prototype.send", {
    apply(ctx) {
      if (typeof ctx.args[0] === "string" && toBot(urls.get(ctx.this))) ctx.args[0] = scrub(ctx.args[0]);
    },
  });
  client.Proxy("fetch", {
    apply(ctx) {
      const [input, init] = ctx.args;
      if (typeof init?.body === "string" && toBot(input?.url ?? input)) ctx.args[1] = { ...init, body: scrub(init.body) };
    },
  });
  client.Proxy("Navigator.prototype.sendBeacon", {
    apply(ctx) {
      if (typeof ctx.args[1] === "string" && toBot(ctx.args[0])) ctx.args[1] = scrub(ctx.args[1]);
    },
  });
}
