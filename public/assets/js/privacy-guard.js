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

/** Debug: reports resources a proxied document fetched without going through Shadow. */
export function watchResources(win, client, page) {
  const own = location.origin;
  const Observer = client?.native?.PerformanceObserver ?? win.PerformanceObserver;
  if (typeof Observer !== "function") return;
  const seen = new Set();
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
  try {
    new Observer((list) => list.getEntries().forEach(check)).observe({ type: "resource", buffered: true });
  } catch (e) {
    console.warn("[leak] resource watch failed", e);
  }
}
