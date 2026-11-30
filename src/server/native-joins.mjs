// Desktop joins the relay can look up by server name (webtransport-relay.mjs, native sessions).
//
// The engine opens its game connection from a worker thread, where Shadow's page can't hand it the
// join script. So the page registers each desktop join here (POST from roblox-join.js) and the
// worker's WebTransport asks the relay for "the join for this host". The host carries the session
// token, so it isn't guessable; entries expire after ten minutes.
//
// Names are {token}-{rcc ip}-{rcc port}.{udmux ip}.qdmux.roblox.com. Joins are kept by the first label
// (token, server, port): the engine may build the name itself with the udmux address of an earlier
// join (the VIP flag roblox-join.js sets), and that label is what identifies the session anyway.
import { qdmuxName } from "../../public/assets/js/roblox-join.js";
import { prewarm } from "./native-bridge.mjs";

const KEEP = 10 * 60_000;
const MAX = 2000;
const joins = new Map(); // first label of the qdmux host -> { joinScript, at }
const sessionOf = (host) => String(host).toLowerCase().split(".")[0];

/** Stores a join script under the name its server is dialed by. Returns the host, or null. */
export function registerNativeJoin(joinScript) {
  if (!joinScript || typeof joinScript !== "object" || !Array.isArray(joinScript.UdmuxEndpoints) || !joinScript.UdmuxEndpoints.length) return null;
  if (JSON.stringify(joinScript).length > 64 * 1024) return null;
  let host;
  try {
    host = String(joinScript.gameFqdn || joinScript.GameFqdn || qdmuxName(joinScript)).toLowerCase();
  } catch {
    return null;
  }
  if (!host.endsWith(".qdmux.roblox.com")) return null;
  const now = Date.now();
  for (const [key, entry] of joins) if (now - entry.at > KEEP) joins.delete(key);
  if (joins.size >= MAX) joins.delete(joins.keys().next().value);
  joins.set(sessionOf(host), { joinScript, at: now });
  prewarm(); // the engine connects a moment after the join: have Python ready
  return host;
}

/** The join script registered for a host, or null. */
export function nativeJoinForHost(host) {
  if (!String(host).toLowerCase().endsWith(".qdmux.roblox.com")) return null;
  const entry = joins.get(sessionOf(host));
  return entry && Date.now() - entry.at < KEEP ? entry.joinScript : null;
}
