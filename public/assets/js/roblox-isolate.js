// Which roblox.com pages run in a process of their own, so that Roblox's scripts (seconds of work per
// page) can't freeze Shadow's interface. The page's answer gets a Document-Isolation-Policy
// (src/client/stomp-transport.js) and its tab a navigated frame instead of a dialed one
// (stomp-engine.js): both ask here.
//
// Only pages for browsing. Signing in and up, account and payment pages stay the way their bot
// checks are known to work in.
const PAGES = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:home|charts|discover|games|users|catalog|bundles|communities|groups|search)(?:\/|$)/i;

export function isolatedPage(url) {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    return protocol === "https:" && hostname === "www.roblox.com" && PAGES.test(pathname);
  } catch {
    return false;
  }
}

/** Chrome and Edge 137+ on a computer: the browsers that take the policy. */
export function canIsolate({ userAgent = "", userAgentData } = navigator) {
  if (userAgentData?.mobile || /\b(?:Android|Mobile)\b/.test(userAgent)) return false;
  return Number(userAgent.match(/Chrome\/(\d+)/)?.[1] ?? 0) >= 137;
}
