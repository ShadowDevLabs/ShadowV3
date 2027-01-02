// Roblox's web player in STomp's transport (stomp-transport.js): the few requests Shadow answers or
// changes. Everything else goes out as the page sent it.
//
//   - A play.roblox.com launch without roblox.com's launch id gets it (that page sends you back
//     to the game's page otherwise).
//   - A browser without WebGPU gets the engine's WebGL renderer, instead of an error.
//   - The hardware simulator's memory limit (slow-network.js), while one is set.
//   - Desktop join, for games that aren't enabled for web play. Opt-in (setting "roblox-desktop-join",
//     behind an at-your-own-risk dialog). Off, the join goes out untouched and a refusal is only reported,
//     so the shell can offer to turn it on.
//
// Desktop join:
//   1. The engine's join goes out as it is. Roblox admits web-enabled games.
//   2. Refused (status 12), the same join goes again as the desktop app's: three headers differ.
//   3. Roblox leaves the server's web name (gameFqdn) out of that answer, so it's filled in from the
//      rest of it. The engine then opens an ordinary WebTransport to that name, which STomp carries
//      over Wisp like any other game's: encrypted in this browser, nothing extra on the server.
// If that connection fails and the server has the native bridge, stomp-h3.js falls back to it.
//
// Cookies are already on these requests; nothing here stores them or sends them anywhere else.

const JOIN = /^\/v1\/join-(game|game-instance|private-game|play-together-game)\/?$/i;
const SETTINGS = /^\/v2\/settings\/application\/(?:Windows|Mac|iOS|Android)?WebClientApp(?:\/bucket\/[^/]+)?\/?$/i; // one per system
const KEEP = 10 * 60_000;
const NOT_FOR_WEB = 12;

const joins = new Map(); // server name -> { joinScript, at }: Roblox's own scripts, for the bridge

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const octets = (ip) => {
  const parts = String(ip ?? "").split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n < 256) ? parts : null;
};

/**
 * The name of a game server's WebTransport gateway, {token}-{server ip}-{port}.{gateway ip}.qdmux.roblox.com,
 * or null if the script lacks a part of it. The gateway is the address after the desktop app's (udmux).
 */
export function gatewayName(js) {
  const udmux = octets(js?.UdmuxEndpoints?.[0]?.Address);
  const server = octets(js?.MachineAddress);
  const port = Number(js?.NetStackPort);
  let token = "";
  try {
    token = hex(Uint8Array.from(atob(js.NetStackTokenValue), (c) => c.charCodeAt(0)));
  } catch {}
  if (!udmux || udmux[3] === 255 || !server || !(port > 0 && port < 65536) || token.length !== 32) return null;
  udmux[3]++;
  return `${token}-${hex(server)}-${port.toString(16).padStart(4, "0")}.${hex(udmux)}.qdmux.roblox.com`;
}

/** Keeps a desktop join's script for the session that follows (also one another transport thread got). */
export function rememberJoin(host, joinScript) {
  const now = Date.now();
  for (const [key, entry] of joins) if (now - entry.at > KEEP) joins.delete(key);
  joins.set(host, { joinScript, at: now });
}

/** The join script behind a WebTransport URL, if a desktop join led to it. */
export function desktopJoinFor(url) {
  const entry = joins.get(new URL(url).hostname);
  return entry && Date.now() - entry.at < KEEP ? entry.joinScript : null;
}

/** What roblox.com puts on a web-play launch: "3f" + the first 16 hex of sha256("wasm-hash-v1:<user id>"). */
export async function wasmJoinId(userId) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`wasm-hash-v1:${userId}`));
  return "3f" + hex(new Uint8Array(digest)).slice(0, 16);
}

let webgpu;
const hasWebGpu = () => (webgpu ??= Promise.resolve(globalThis.navigator?.gpu?.requestAdapter()).then(Boolean, () => false));

// ---------------------------------------------------------------- requests
// `send(url, method, body, headers)` is the transport's own request. Headers are [name, value] pairs.

const header = (headers, name) => headers.find(([n]) => n.toLowerCase() === name)?.[1];
/** `headers` with these set, replacing any there. */
const withHeaders = (headers, set) => [...headers.filter(([n]) => !(n.toLowerCase() in set)), ...Object.entries(set)];
const textOf = (body) => (body == null ? "" : new Response(body).text());

/** `res` with a replaced body (already decoded, so its length and encoding no longer hold). */
const answer = (res, text) => ({
  status: res.status,
  statusText: res.statusText,
  headers: res.headers.filter(([n]) => !/^content-(length|encoding)$/i.test(n)),
  body: new Response(text).body,
});

/** Reports `{ refused: place }` and `{ join: [name, script] }` to `report`; `places` were refused for web before. */
export class RobloxRequests {
  constructor({ desktop = false, places = [], report = () => {}, memoryLimit = () => 0 } = {}) {
    this.memoryLimit = memoryLimit;
    this.desktop = desktop;
    this.places = new Set(places.map(String));
    this.report = report;
    this.users = new Map(); // session cookie -> user id, in memory only
  }

  /** The answer to a request Shadow has a part in, or null: then it goes as usual. */
  async request(send, url, method, body, headers) {
    if (url.hostname === "play.roblox.com") return this.launch(send, url, method, headers);
    if (url.hostname === "gamejoin.roblox.com" && method === "POST" && JOIN.test(url.pathname)) return this.join(send, url, body, headers);
    if (/^clientsettings(cdn)?\.roblox\.com$/.test(url.hostname) && method === "GET" && SETTINGS.test(url.pathname)) return this.settings(send, url, headers);
    return null;
  }

  async settings(send, url, headers) {
    const [res, webgpu] = await Promise.all([send(url, "GET", null, headers), hasWebGpu()]);
    const memory = this.memoryLimit();
    if ((webgpu && !memory) || res.status !== 200) return res;
    const text = await textOf(res.body);
    const settings = parse(text);
    if (!settings?.applicationSettings) return answer(res, text);
    if (!webgpu) settings.applicationSettings.FFlagWasmPreferWebGPU = "False";
    // The hardware simulator: the engine gets this much memory and no more (64 KB a page).
    if (memory) settings.applicationSettings.FIntWasmMemoryPages = String(memory * 16);
    return answer(res, JSON.stringify(settings));
  }

  /** The signed-in user's id, asked for once per session. */
  async userId(send, cookie, headers) {
    const session = cookie.match(/\.ROBLOSECURITY=([^;]+)/)?.[1];
    if (!session) return null;
    if (!this.users.has(session)) {
      const sent = [["accept", "application/json"], ["cookie", cookie], ...headers.filter(([n]) => n.toLowerCase() === "user-agent")];
      const res = await send(new URL("https://users.roblox.com/v1/users/authenticated"), "GET", null, sent);
      const id = parse(await textOf(res.body))?.id;
      if (!id) return null;
      this.users.set(session, id);
    }
    return this.users.get(session);
  }

  async launch(send, url, method, headers) {
    if (method !== "GET" || !/^\/games\/start\/?$/i.test(url.pathname)) return null;
    if (!url.searchParams.get("placeId") || url.searchParams.has("wasmJoinId")) return null;
    const cookie = header(headers, "cookie");
    if (!cookie) return null;
    try {
      const id = await this.userId(send, cookie, headers);
      if (!id) return null;
      const to = new URL(url);
      to.searchParams.set("wasmJoinId", await wasmJoinId(id));
      return { status: 302, statusText: "Found", headers: [["location", to.href], ["cache-control", "no-store"]], body: null };
    } catch {
      return null;
    }
  }

  async join(send, url, body, headers) {
    const sent = await textOf(body);
    const place = String(parse(sent)?.placeId ?? "");

    // As the engine sent it, unless Roblox is known to refuse this place for web.
    if (!this.desktop || !this.places.has(place)) {
      const res = await send(url, "POST", sent, headers);
      const text = await textOf(res.body);
      if (res.status !== 200 || parse(text)?.status !== NOT_FOR_WEB) return answer(res, text);
      this.places.add(place);
      this.report({ refused: place });
      if (!this.desktop) return answer(res, text);
    }

    // As the desktop app would. A 403 with a fresh CSRF token is the engine's to retry, as on any join.
    const res = await send(url, "POST", sent, withHeaders(headers, {
      "rbx-user-agent": "Roblox/Darwin",
      origin: "https://www.roblox.com",
      referer: "https://www.roblox.com/",
    }));
    // Answered for www.roblox.com, read by the engine on play.roblox.com: STomp checks CORS as the browser does.
    res.headers = withHeaders(res.headers, {
      "access-control-allow-origin": header(headers, "origin") || "https://play.roblox.com",
      "access-control-allow-credentials": "true",
      "access-control-expose-headers": [header(res.headers, "access-control-expose-headers"), "x-csrf-token"].filter(Boolean).join(", "),
    });
    const text = await textOf(res.body);
    const told = parse(text);
    const script = told?.joinScript;
    const name = script && (script.gameFqdn || gatewayName(script));
    console.info(`[desktop join] place ${place}: HTTP ${res.status}, status ${told?.status}${script ? (name ? ", got a server" : ", got a server without a usable address") : ""}`);
    if (!name) return answer(res, text);
    rememberJoin(name.toLowerCase(), script);
    this.report({ join: [name.toLowerCase(), script] });
    return answer(res, JSON.stringify({ ...told, joinScript: { ...script, gameFqdn: name } }));
  }
}
