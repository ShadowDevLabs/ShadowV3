// Only public presentation assets. Both the transport and the server use this allowlist.
export function robloxStyleType(path) {
  if (path === "/current/human-captcha/challenge.css") return "text/css";
  const font = /^\/current\/fonts\/builder-sans\/BuilderSans-(?:(?:Thin|Light|Medium|SemiBold|Bold|ExtraBold)(?:Italic)?|Regular|Italic)\.(woff2?)$/.exec(path);
  return font ? "font/" + font[1] : null;
}

export function enableRobloxStyleFallback(transport) {
  const request = transport.request.bind(transport);
  transport.request = async (url, method, body, headers, signal) => {
    if (method !== "GET" || url.origin !== "https://cdn.foundation.roblox.com" || url.search || !robloxStyleType(url.pathname)) {
      return request(url, method, body, headers, signal);
    }
    const original = await request(url, method, body, headers, signal);
    if (!new Headers(original.headers).get("content-type")?.toLowerCase().startsWith("text/html")) return original;
    try {
      const asset = await fetch("/v1/api/roblox-style" + url.pathname, { signal });
      if (asset.ok && asset.headers.get("content-type")?.split(";")[0] === robloxStyleType(url.pathname)) {
        original.body?.cancel?.().catch(() => {});
        return { status: 200, statusText: "OK", body: asset.body, headers: [
          ["content-type", robloxStyleType(url.pathname)], ["access-control-allow-origin", "*"],
        ] };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    return original;
  };
}
