// STomp's transport as Shadow runs it: the epoxy build STomp pins, with the requests Shadow has a part
// in for Roblox's web player (roblox-join.js) taken out first. STomp imports this module in its
// transport worker, and again in each extra thread it starts. Served by src/server/stomp.mjs, which
// fills in the "shadow:" imports.
import EpoxyTransport from "shadow:epoxy";
import { directFetch } from "../../public/assets/js/direct-cdn.js";
import { isolatedPage } from "../../public/assets/js/roblox-isolate.js";
import { memoryLimit, overSlowNetwork, simulate } from "./slow-network.js";
import { RobloxRequests, desktopJoinFor, rememberJoin } from "./roblox-join.js";

export * from "shadow:epoxy";

let relay = null;
let wisp = null;
let channel = null;
/** For stomp-h3.js: the Wisp server's address. */
export const wispServer = () => wisp;

/** One channel per thread, to the shell (stomp-engine.js) and the other threads. */
function listen(name) {
  if (channel?.name === name) return;
  channel?.close();
  channel = new BroadcastChannel(name);
  channel.onmessage = ({ data }) => {
    if (data?.join) rememberJoin(...data.join);
    if (data?.sim) simulate(data.sim);
  };
  channel.postMessage({ simulated: true }); // asks the shell for the above
}

/** For stomp-h3.js: the join script, if a desktop join led to `url`, and the server's relay, if it has one. */
export const desktopSession = (url) => {
  const joinScript = desktopJoinFor(url);
  return joinScript && { joinScript, relay };
};

/** Big public files (the game engine's) straight from their CDN, in the browser's own cache; null: proxy it. */
async function direct(remote, method, headers, signal) {
  if (method !== "GET") return null;
  const res = await directFetch(remote, method, headers, signal);
  if (!res) return null;
  return {
    status: res.status,
    statusText: res.statusText,
    headers: [
      // Decoded already. no-store: the browser keeps it, a copy in STomp's cache would only cost time.
      ...[...res.headers].filter(([name]) => !/^(content-(encoding|length)|cache-control|expires)$/.test(name)),
      ["cache-control", "no-store"],
      // What these hosts send, which a cross-origin fetch doesn't show.
      ["access-control-allow-origin", "*"],
      ["cross-origin-resource-policy", "cross-origin"],
    ],
    body: res.body,
  };
}

const isDocument = (method, headers) => method === "GET" && headers.some(([name, value]) => /^sec-fetch-dest$/i.test(name) && value === "document");

/** A browsing page of roblox.com, answered as if it asked for a process of its own. */
function isolated(res) {
  const html = res.headers.some(([name, value]) => /^content-type$/i.test(name) && /^text\/html/i.test(value));
  if (html) res.headers = [...res.headers.filter(([name]) => !/^document-isolation-policy$/i.test(name)), ["document-isolation-policy", "isolate-and-credentialless"]];
  return res;
}

export default class ShadowTransport extends EpoxyTransport {
  /** `shadow`: { channel, wisp, isolate, relay, desktop, places } from stomp-engine.js; the rest is epoxy's. */
  constructor({ shadow, ...options }) {
    super(options);
    if (!shadow) return;
    listen(shadow.channel);
    relay = shadow.relay;
    wisp = shadow.wisp;
    this.isolate = shadow.isolate === true;
    this.roblox = new RobloxRequests({ ...shadow, memoryLimit, report: (message) => channel.postMessage(message) });
  }

  request(remote, method, body, headers, signal) {
    return overSlowNetwork(() => this.answer(remote, method, body, headers, signal));
  }

  async answer(remote, method, body, headers, signal) {
    if (this.roblox && /(^|\.)roblox\.com$/.test(remote.hostname)) {
      const send = (url, verb, payload, fields) => super.request(url, verb, payload, fields, signal);
      const answered = await this.roblox.request(send, remote, method, body, headers);
      if (answered) return answered;
    }
    if (this.isolate && isolatedPage(remote.href) && isDocument(method, headers)) return isolated(await super.request(remote, method, body, headers, signal));
    return (await direct(remote, method, headers, signal)) ?? super.request(remote, method, body, headers, signal);
  }
}
