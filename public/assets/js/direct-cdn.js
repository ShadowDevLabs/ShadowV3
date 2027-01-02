// Fetch some public CDN files straight from the browser instead of through the proxy server.
//
// Only hosts that serve public, cookie-free files to any origin (Access-Control-Allow-Origin: *,
// Cross-Origin-Resource-Policy: cross-origin) are on the list. Roblox's engine alone is 25 MB
// (108 MB unpacked) and 136 MB in 2900 content files; when the network lets the browser reach the CDN, that never touches Shadow's
// server, and the browser's cache keeps it for the next session. If the CDN is blocked, slow to
// answer or refuses, the request goes through the proxy as usual.
//
// Used by STomp's transport (src/client/stomp-transport.js), and on Scramjet tabs by ShadowPlugin's
// fetch hook (src/client/proxy-entry.js) through tabs.js.

const DIRECT_HOSTS = [/(^|\.)rbxcdn\.com$/i];
// roblox.com's own page scripts, styles and images come through the proxy like the page itself:
// loading them from the user's network while the page comes from Shadow's tells Roblox's bot
// checks the session spans two networks. Only the engine's big downloads go direct.
const PROXIED_HOSTS = /^(js|css|static|images|apis|tr|t\d|thumbnails)\.rbxcdn\.com$/i;
const PROXIED_PATHS = /\.(m?js|css|png|jpe?g|gif|webp|svg|ico|woff2?|json)(\?|$)/i;
// The engine's own host: nothing but its files, whatever their extension.
const ENGINE_HOST = "setup.rbxcdn.com";
const HEADERS_TIMEOUT = 4000;
// Headers worth passing on. No cookies or auth: these are public files, fetched credential-free.
const FORWARD = new Set(["range", "if-range", "if-none-match", "if-modified-since", "accept", "accept-language"]);

/** Hosts that failed directly this session (blocked by the network): proxied from then on. */
const blocked = new Set();

/** True if `url` is a candidate for a direct fetch. */
export function directCandidate(url) {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol !== "https:" || blocked.has(hostname)) return false;
    return hostname === ENGINE_HOST || (DIRECT_HOSTS.some((re) => re.test(hostname)) && !PROXIED_HOSTS.test(hostname) && !PROXIED_PATHS.test(pathname));
  } catch {
    return false;
  }
}

/**
 * Fetches `url` from the browser itself. Resolves with the Response, or null to fall back to the
 * proxy. `headers`: the request's raw [name, value] list. `signal`: the request was given up.
 */
export async function directFetch(url, method = "GET", headers = [], signal = null) {
  if (!directCandidate(url)) return null;
  const host = new URL(url).hostname;
  const init = { method, mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", cache: "default", headers: {} };
  for (const [name, value] of headers) if (FORWARD.has(String(name).toLowerCase())) init.headers[name] = value;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), HEADERS_TIMEOUT);
  if (signal?.aborted) abort.abort();
  signal?.addEventListener("abort", () => abort.abort(), { once: true });
  try {
    const response = await fetch(url, { ...init, signal: abort.signal });
    clearTimeout(timer);
    // Errors from the CDN go through the proxy too: the proxy's answer is the one the page should see.
    if (!response.ok && response.status !== 304 && response.status !== 206) return null;
    return response;
  } catch {
    clearTimeout(timer);
    if (!signal?.aborted) blocked.add(host); // network-blocked (or a filter's block page, which fails CORS)
    return null;
  }
}
