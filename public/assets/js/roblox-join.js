// Desktop join: Roblox games that aren't enabled for web play, played in the web player anyway.
//
// Opt-in (setting "roblox-desktop-join", behind an at-your-own-risk dialog). Off, nothing here runs.
// Method from RubiksHead WebPort (github.com/Rubiks-Head/RobloxWebport, docs/METHOD.md):
//
//   1. The engine's join request goes out as it is (web play). Roblox admits web-enabled games.
//   2. Refused (status 12), it's sent again shaped like the desktop launcher's: Roblox/WinInet user
//      agent, www.roblox.com origin, the launcher's body. Admitted, but the server it assigns speaks
//      the native transport and has no web address (gameFqdn null).
//   3. The join script gets the qdmux address the native client would use, and the engine's
//      WebTransport to it goes to Shadow's relay with the unmodified join script, where
//      RubiksHead's quic_bridge.py (src/server/native-bridge.mjs) speaks the native protocol.
//   4. Client settings turn on the engine's RbxTransport path for that.
//
// Runs in the shell, on requests the proxy makes for the player page (ShadowPlugin's fetch hook).
// Cookies are already on those requests; nothing here stores or sends them anywhere else.

const JOIN = /^\/v1\/join-(game|game-instance|private-game|play-together-game)\/?$/i;
const SETTINGS = /^\/v2\/settings\/application\//i;
const QDMUX = "qdmux.roblox.com";
const KEEP = 10 * 60_000;

const joins = new Map(); // qdmux host -> { joinScript, at }: the unmodified scripts the bridge needs
// placeId -> time Roblox last refused it for web. Kept for a week in this browser, so the next launch
// goes straight to the desktop request instead of waiting for the same refusal first.
const PLACES_KEY = "shadow-desktop-places";
const PLACES_KEEP = 7 * 24 * 60 * 60_000;
const desktopPlaces = new Map(
  (() => {
    try {
      return Object.entries(JSON.parse(globalThis.localStorage?.getItem(PLACES_KEY) || "{}")).filter(([, at]) => Date.now() - at < PLACES_KEEP);
    } catch {
      return [];
    }
  })(),
);
function rememberDesktopPlace(place) {
  desktopPlaces.set(place, Date.now());
  try {
    const recent = [...desktopPlaces].filter(([, at]) => Date.now() - at < PLACES_KEEP).slice(-500);
    globalThis.localStorage?.setItem(PLACES_KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch {}
}
let lastVip = "";

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const ipHex = (ip) => String(ip ?? "").split(".").map((n) => (+n).toString(16).padStart(2, "0")).join("");
const b64bytes = (s) => {
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
};

/** The native client's server name: {token}-{rcc ip}-{rcc port}.{udmux ip}.qdmux.roblox.com */
export function qdmuxName(js) {
  const udmux = js.UdmuxEndpoints[0];
  const token = hex(b64bytes(js.NetStackTokenValue || js.TokenValue || "")).padEnd(32, "0");
  const rcc = ipHex(js.MachineAddress || js.ServerConnections?.[0]?.Address);
  const port = (+js.NetStackPort || udmux.Port || 0).toString(16).padStart(4, "0");
  return `${token}-${rcc}-${port}.${ipHex(udmux.Address)}.${QDMUX}`;
}

function setNames(o, name) {
  if (!o || typeof o !== "object") return;
  for (const key of Object.keys(o)) {
    // null included: a launcher-shaped join comes back with gameFqdn null (RubiksHead left it so and
    // had the engine generate the name from DFString...QdmuxVip, which only a previous join can set).
    if (/dnsname|fqdn|hostname/i.test(key) && (o[key] === null || typeof o[key] !== "object")) o[key] = name;
    else setNames(o[key], name);
  }
}

/**
 * Tells Shadow's server about a desktop join. The engine connects from a worker thread the page can't
 * reach, so the relay looks the join up by server name (src/server/native-joins.mjs).
 */
async function registerJoin(text) {
  let joinScript;
  try {
    const body = JSON.parse(text);
    joinScript = body?.joinScript ?? body?.JoinScript;
  } catch {}
  if (!Array.isArray(joinScript?.UdmuxEndpoints) || typeof location === "undefined") return;
  try {
    const res = await fetch("/v1/api/native-join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ joinScript }) });
    if (!res.ok) console.warn(`[desktop join] the server didn't take the join (HTTP ${res.status})`);
  } catch (e) {
    console.warn("[desktop join] couldn't register the join with the server", e);
  }
}

/** A join response with its server name filled in; remembers the unmodified script for the bridge. */
export function prepareJoin(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return text;
  }
  const js = body?.joinScript ?? body?.JoinScript;
  if (!Array.isArray(js?.UdmuxEndpoints) || !js.UdmuxEndpoints.length) return text;
  const original = structuredClone(js);
  const name = js.gameFqdn || js.GameFqdn || qdmuxName(js);
  setNames(js, name);
  lastVip = js.UdmuxEndpoints[0].Address || lastVip;
  const now = Date.now();
  for (const [host, entry] of joins) if (now - entry.at > KEEP) joins.delete(host);
  joins.set(name.toLowerCase(), { joinScript: original, at: now });
  return JSON.stringify(body);
}

/** The join script for a WebTransport URL to a native server, or null. */
export function nativeJoinFor(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host.endsWith("." + QDMUX)) return null;
  // The name the engine dials is normally the one prepareJoin gave it. If the engine built its own
  // (the GenerateGameFqdn flag), the newest join from the last two minutes is the one it means.
  let entry = joins.get(host);
  if (!entry) for (const e of joins.values()) if (!entry || e.at > entry.at) entry = e;
  const maxAge = joins.has(host) ? KEEP : 2 * 60_000;
  return entry && Date.now() - entry.at < maxAge ? entry.joinScript : null;
}

/** Client settings with the engine's native transport (RbxTransport) path turned on. */
export function prepareClientSettings(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return text;
  }
  const s = (body.applicationSettings ??= {});
  Object.assign(s, {
    FFlagUseRbxTransportClient3: "True",
    FFlagUseRbxTransportClient3_PlaceFilter: "True",
    FFlagRbxTransportRuntime: "True",
    FFlagRbxTransportConnectionFailureFallbackToRakNet: "False",
    DFFlagRbxTransportUseGameFqdn2: "True",
    DFFlagRbxTransportTakeServerCapabilitiesFromJoin: "True",
    DFFlagDebugRbxTransportGenerateGameFqdn: "True",
  });
  if (lastVip) s.DFStringDebugRbxTransportQdmuxVip = s.DFStringRbxTransportQdmuxVip = lastVip;
  return JSON.stringify(body);
}

// ---------------------------------------------------------------- requests

const header = (headers, name) => headers.find(([n]) => n.toLowerCase() === name)?.[1];
const without = (headers, ...names) => headers.filter(([n]) => !names.includes(n.toLowerCase()));

/** A Response the proxy can hand the page, with a replaced body. */
function answer(res, text) {
  const headers = new Headers();
  for (const [name, value] of res.rawHeaders ?? [...res.headers]) {
    if (!/^(content-length|content-encoding|set-cookie)$/i.test(name)) headers.append(name, value);
  }
  return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

async function joinRequest(client, url, init) {
  const sent = init.body == null ? "" : await new Response(init.body).text();
  let body = {};
  try {
    body = JSON.parse(sent);
  } catch {}
  const place = String(body.placeId ?? "");
  const send = (headers, payload) => client.fetch(url, { ...init, headers, body: payload });

  // 1. As the engine sent it, unless Roblox refused this place for web a moment ago.
  if (!(Date.now() - (desktopPlaces.get(place) ?? 0) < PLACES_KEEP)) {
    const res = await send(init.headers, sent);
    const text = await res.text();
    let status, message;
    try {
      ({ status, message } = JSON.parse(text));
    } catch {}
    // 0: queued (the engine asks again), 2: admitted. Errors (CSRF, sign-in) are the engine's to handle.
    if (res.status !== 200 || status === 0 || status === 2 || status === undefined) return answer(res, text);
    console.info(`[desktop join] place ${place}: web join refused (status ${status}${message ? `, "${message}"` : ""}); trying the desktop launcher's request`);
    rememberDesktopPlace(place);
  } else {
    console.info(`[desktop join] place ${place}: not made for web (seen before); going straight to the desktop request`);
  }

  // 2. The desktop launcher's shape.
  const uuid = () => crypto.randomUUID();
  const launcher = {
    placeId: body.placeId,
    isTeleport: false,
    gameJoinAttemptId: body.gameJoinAttemptId || uuid(),
    browserTrackerId: 0,
    playSessionId: uuid(),
    eventId: uuid(),
    launchData: "",
    joinAttemptOrigin: "PlayButton",
  };
  for (const key of ["jobId", "followUserId", "gameId", "accessCode", "linkCode"]) if (body[key] !== undefined) launcher[key] = body[key];
  let headers = [
    ...without(init.headers, "user-agent", "rbx-user-agent", "referer", "origin", "content-type"),
    ["user-agent", "Roblox/WinInet"],
    ["referer", "https://www.roblox.com/"],
    ["origin", "https://www.roblox.com"],
    ["content-type", "application/json"],
  ];
  let res = await send(headers, JSON.stringify(launcher));
  const token = res.headers.get("x-csrf-token");
  if (res.status === 403 && token && token !== header(headers, "x-csrf-token")) {
    headers = [...without(headers, "x-csrf-token"), ["x-csrf-token", token]];
    res = await send(headers, JSON.stringify(launcher));
  }
  const text = await res.text();
  let result = `HTTP ${res.status}`;
  try {
    const j = JSON.parse(text);
    result += `, status ${j.status}${j.message ? `, "${j.message}"` : ""}${j.joinScript ? ", got a server" : ""}`;
  } catch {}
  console.info(`[desktop join] place ${place}: desktop launcher's request -> ${result}`);
  if (res.status === 200) await registerJoin(text);
  return answer(res, res.status === 200 ? prepareJoin(text) : text);
}

/** Whether Roblox refused this place for web play recently (in this browser). */
export const notMadeForWeb = (place) => Date.now() - (desktopPlaces.get(String(place)) ?? 0) < PLACES_KEEP;

/** Whether a request is the engine's game join. */
export const isJoinRequest = (url, init) => {
  try {
    const u = new URL(String(url));
    return u.hostname === "gamejoin.roblox.com" && JOIN.test(u.pathname) && (init?.method ?? "GET").toUpperCase() === "POST";
  } catch {
    return false;
  }
};

/**
 * Desktop join off: sends the engine's join exactly as it is and hands back Roblox's answer
 * unchanged. If Roblox refused the place for web (status 12, which the player shows as an error), it
 * remembers the place and calls `onRefused(placeId)` so the shell can offer to turn desktop join on.
 */
export async function watchWebJoin(client, url, init, onRefused) {
  const sent = init.body == null ? "" : await new Response(init.body).text();
  const res = await client.fetch(new URL(String(url)), { ...init, body: sent });
  const text = await res.text();
  let status, place = "";
  try {
    ({ status } = JSON.parse(text));
  } catch {}
  try {
    place = String(JSON.parse(sent).placeId ?? "");
  } catch {}
  if (res.status === 200 && status === 12) {
    console.info(`[desktop join] off; place ${place}: web join refused (status 12)`);
    rememberDesktopPlace(place);
    try {
      onRefused(place);
    } catch {}
  }
  return answer(res, text);
}

/**
 * For ShadowPlugin's fetch hook. Resolves with a Response for the requests desktop join changes
 * (the join itself, client settings), or null to let the request go as usual.
 */
export async function robloxRequest(client, url, init) {
  const u = new URL(String(url));
  if (u.hostname === "gamejoin.roblox.com" && JOIN.test(u.pathname) && (init.method ?? "GET").toUpperCase() === "POST") {
    return joinRequest(client, u, init);
  }
  if (/^clientsettings(cdn)?\.roblox\.com$/.test(u.hostname) && SETTINGS.test(u.pathname)) {
    const res = await client.fetch(u, init);
    if (res.status !== 200) return answer(res, await res.text());
    return answer(res, prepareClientSettings(await res.text()));
  }
  return null;
}
