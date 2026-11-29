// Fetch some public CDN files straight from the browser instead of through the proxy server.
//
// Only hosts that serve public, cookie-free files to any origin (Access-Control-Allow-Origin: *,
// Cross-Origin-Resource-Policy: cross-origin) are on the list. Roblox's engine alone is ~100 MB
// a play session; when the network lets the browser reach the CDN, that never touches Shadow's
// server, and the browser's cache keeps it for the next session. If the CDN is blocked, slow to
// answer or refuses, the request goes through the proxy as usual.
//
// Used by ShadowPlugin's fetch hook (src/client/proxy-entry.js) through tabs.js.

const DIRECT_HOSTS = [/(^|\.)rbxcdn\.com$/i];
const HEADERS_TIMEOUT = 5000;
// Headers worth passing on. No cookies or auth: these are public files, fetched credential-free.
const FORWARD = new Set(["range", "if-range", "if-none-match", "if-modified-since", "accept", "accept-language"]);

/** Hosts that failed directly this session (blocked by the network): proxied from then on. */
const blocked = new Set();

/** True if `url` is a candidate for a direct fetch. */
export function directCandidate(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && !blocked.has(hostname) && DIRECT_HOSTS.some((re) => re.test(hostname));
  } catch {
    return false;
  }
}

/**
 * Fetches `url` from the browser itself. Resolves with the Response, or null to fall back to the
 * proxy. `headers`: the request's raw [name, value] list.
 */
export async function directFetch(url, method = "GET", headers = []) {
  if (!directCandidate(url)) return null;
  const host = new URL(url).hostname;
  const init = { method, mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", cache: "default", headers: {} };
  for (const [name, value] of headers) if (FORWARD.has(String(name).toLowerCase())) init.headers[name] = value;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), HEADERS_TIMEOUT);
  try {
    const response = await fetch(url, { ...init, signal: abort.signal });
    clearTimeout(timer);
    // Errors from the CDN go through the proxy too: the proxy's answer is the one the page should see.
    if (!response.ok && response.status !== 304 && response.status !== 206) return null;
    return response;
  } catch {
    clearTimeout(timer);
    blocked.add(host); // network-blocked (or a filter's block page, which fails CORS)
    return null;
  }
}
