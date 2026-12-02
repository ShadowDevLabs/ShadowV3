// Signs a mirror in to the visitor's Shadow account by itself. On load, if this mirror has accounts
// but no session, a hidden frame opens the central login site (silent mode of account.html). If the
// visitor is signed in there and the browser lets that frame see its cookie, it runs the same
// challenge -> grant -> finish handshake as the account tab (choose.js), and then sync.js pulls the
// account's settings, theme, bookmarks and shortcuts onto this mirror. Nothing shows unless it worked.
import { getAccount } from "/assets/js/shadow-account.js";

const KEY = "shadow-account-autoconnect";
const RETRY = 30 * 60_000; // signed out centrally: don't ask again for a while
const API = "/v1/api/account";

async function connect() {
  let last = 0;
  try {
    last = +localStorage.getItem(KEY) || 0;
  } catch {}
  if (Date.now() - last < RETRY) return;
  const account = await getAccount({ fresh: true });
  if (!account.enabled || account.signedIn) return;
  const config = await fetch(API + "/enabled", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  const primary = config?.primary;
  if (!primary) return;
  const { probe } = await import(API + "/probe.js");
  if (!(await probe(primary))) return;
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {}

  const frame = document.createElement("iframe");
  frame.title = "Shadow account";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.referrerPolicy = "origin";
  frame.allow = "storage-access " + primary;
  frame.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none";
  frame.src = primary + "/?" + new URLSearchParams({ mirror: location.origin, tab: "1", central: "1", silent: "1" });

  const done = new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), 20_000);
    const notify = (type, extra = {}) => frame.contentWindow?.postMessage({ type, ...extra }, primary);
    async function onMessage(e) {
      if (e.source !== frame.contentWindow || e.origin !== primary) return;
      try {
        if (e.data?.type === "silent-signed-out") return finish(false);
        if (e.data?.type === "mirror-challenge") {
          const r = await fetch(API + "/challenge", { method: "POST", cache: "no-store" });
          if (!r.ok) return finish(false);
          notify("challenge-ready", await r.json());
        }
        if (e.data?.type === "mirror-grant") {
          const url = new URL(e.data.url);
          if (url.origin !== location.origin || url.pathname !== API + "/finish") return finish(false);
          url.searchParams.set("tab", "1");
          const r = await fetch(url, { redirect: "error", cache: "no-store" });
          if (r.status !== 204) return finish(false);
          notify("mirror-connected");
          finish(true);
        }
      } catch {
        finish(false);
      }
    }
    function finish(ok) {
      clearTimeout(timer);
      removeEventListener("message", onMessage);
      setTimeout(() => frame.remove(), 500);
      resolve(ok);
    }
    addEventListener("message", onMessage);
  });
  document.body.append(frame);
  if (!(await done)) return;

  try {
    localStorage.removeItem(KEY);
  } catch {}
  const me = await getAccount({ fresh: true });
  // Ads/perks, then account sync (which pulls the account's settings and applies its theme).
  window.shadowAccount?.refresh?.();
  await new Promise((r) => setTimeout(r, 2500));
  // Pages already open (new tab, home) read their settings on load: reload the Shadow ones.
  try {
    const tabs = window.tabs;
    for (const tab of tabs?.tabsArr ?? []) {
      const url = tab.url ?? "";
      if (/^shadow:\/\/(home|newtab|new)?\/?$/i.test(url) || /^\/(home\/|new\.html)/.test(url)) tab.iframe?.contentWindow?.location.reload();
    }
  } catch {}
  const { toast } = await import("/assets/js/ui.js");
  toast(`Signed in as ${me.name || "your Shadow account"}. Your settings, theme and bookmarks are synced here.`, { title: "Shadow account", timeout: 6000 });
}

if (document.readyState === "complete") setTimeout(connect, 1200);
else addEventListener("load", () => setTimeout(connect, 1200), { once: true });
