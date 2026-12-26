// Tells the server this Shadow window is open, once a minute, for the admin dashboard's "online now"
// and visitors per day (src/server/metrics.mjs). Sends a random id for this window and whether it's
// in the foreground; the member cookie, when signed in, makes it count as a signed-in member.
(() => {
  const id = (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^\w-]/g, "");
  const body = (leave) => JSON.stringify({ id, visible: document.visibilityState === "visible", leave: leave || undefined });
  const ping = () => fetch("/v1/api/presence", { method: "POST", body: body(), keepalive: true, credentials: "same-origin", headers: { "Content-Type": "text/plain" } }).catch(() => {});
  ping();
  setInterval(ping, 60_000);
  let last = 0;
  document.addEventListener("visibilitychange", () => {
    if (Date.now() - last < 15_000) return;
    last = Date.now();
    ping();
  });
  addEventListener("pagehide", () => {
    try {
      navigator.sendBeacon("/v1/api/presence", body(true));
    } catch {}
  });
})();
