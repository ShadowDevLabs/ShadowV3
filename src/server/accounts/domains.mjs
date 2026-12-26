// Caddy's local on-demand TLS decision is authoritative. Never follow a registry redirect.
// isCdnHost: hostnames saved through /v1/api/cdn-hosts (CDN mirrors the TLS registry can't approve).
export function accountDomains(env, primary, lookup = fetch, isCdnHost = () => false) {
  const mirrors = new Set(
    (env.SHADOW_ACCOUNT_MIRRORS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const port = String(env.SHADOW_ACCOUNT_PORT || 8443);
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535 || +port === 443)
    throw Error("Invalid account fallback port");
  const fallback = (site) => {
    const u = new URL(site);
    u.port = port;
    return u.origin;
  };
  for (const site of mirrors) {
    if (
      site === primary ||
      fallback(site) === primary ||
      fallback(site) === site ||
      new URL(site).origin !== site ||
      !site.startsWith("https://")
    )
      throw Error("Invalid account mirror origin");
  }
  const hostOf = (site) => {
    try {
      const u = new URL(site);
      if (
        u.protocol === "https:" &&
        site === u.origin &&
        site !== primary &&
        u.port !== port &&
        (!u.port || mirrors.has(site)) &&
        /^[a-z0-9.-]+$/i.test(u.hostname)
      )
        return u.hostname;
    } catch {}
  };
  async function approved(site) {
    const hostname = hostOf(site);
    if (!hostname) return false;
    if (isCdnHost(hostname)) return true;
    const url = new URL("http://localhost:5555/check");
    url.searchParams.set("domain", hostname);
    try {
      const res = await lookup(url, {
        redirect: "error",
        signal: AbortSignal.timeout(1600),
      });
      if (!res.ok) return false;
      const body = (await res.text()).trim();
      if (body.startsWith("{")) return JSON.parse(body).allowed === true;
      return ["", "ok", "true", "allowed", "1"].includes(body.toLowerCase());
    } catch {
      return false;
    }
  }
  function mirrorForLogin(site) {
    for (const m of mirrors) if (fallback(m) === site) return m;
    try {
      const u = new URL(site);
      if (u.port === port) return "https://" + u.hostname;
    } catch {}
  }
  /** A CDN mirror: its port 8443 reaches the CDN, not this server, so it has no fallback login. */
  const isCdn = (site) => {
    const hostname = hostOf(site);
    return !!hostname && !!isCdnHost(hostname);
  };
  return { approved, fallback, mirrorForLogin, isCdn };
}
