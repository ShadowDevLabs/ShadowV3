import { probe } from "./probe.js";
// This document stays in the Shadow tab. Only the isolated child frame sees account credentials.
(async () => {
  if (window === window.top) {
    location.replace("/?url=shadow://" + (document.body.dataset.page || "login"));
    return;
  }
  const { primary, fallback, page = "" } = document.body.dataset;
  const status = document.querySelector("p");
  let frame, activeOrigin, timer, consent;
  const tabs = window.parent.tabs;
  // The login site can't read this mirror's theme, so hand it over: the theme's name (as saved, so
  // obfuscated class names don't matter) and the shell's computed colours (covers custom themes).
  const THEME_VARS = ["--background", "--primary", "--primary-dark", "--secondary", "--accent", "--accent-light",
    "--accent-glow", "--border", "--text", "--text-muted", "--hover-danger", "--active-tab"];
  function theme() {
    const out = { name: "", vars: {} };
    try {
      const root = window.parent.document.documentElement;
      const style = window.parent.getComputedStyle(root);
      for (const key of THEME_VARS) {
        const value = style.getPropertyValue(key).trim();
        if (value) out.vars[key] = value;
      }
      out.name = window.parent.localStorage.getItem("theme") || "";
    } catch {}
    return out;
  }
  {
    const vars = theme().vars;
    if (vars["--primary"]) document.body.style.background = vars["--primary"];
    if (vars["--text"]) document.body.style.color = vars["--text"];
  }
  try {
    new MutationObserver(() => frame && activeOrigin && notify("theme", { theme: theme() })).observe(
      window.parent.document.documentElement,
      { attributes: true, attributeFilter: ["class", "style"] },
    );
  } catch {}
  const owner = tabs?.tabsArr.find(
    (tab) => tab.iframe.contentWindow === window,
  );
  function unavailable() {
    clearTimeout(timer);
    frame?.remove();
    status.textContent = "Shadow accounts are unavailable on this mirror.";
  }
  async function mount(site) {
    frame?.remove();
    if (!site || !(await probe(site)))
      return site === primary ? mount(fallback) : unavailable();
    activeOrigin = site;
    frame = document.createElement("iframe");
    frame.title = document.title;
    frame.referrerPolicy = "origin";
    frame.allow = [
      ...(site === primary ? ["storage-access " + primary] : []),
      ...(page === "desktops" ? ["fullscreen", "autoplay", "clipboard-read", "clipboard-write"] : []),
    ].join("; ");
    frame.src =
      site + "/" + page + "?" + new URLSearchParams({ mirror: location.origin, tab: "1", central: site === primary ? "1" : "0", theme: JSON.stringify(theme()) });
    document.body.append(frame);
    timer = setTimeout(
      () => (site === primary ? mount(fallback) : unavailable()),
      7000,
    );
  }
  function notify(type, extra = {}) {
    frame.contentWindow.postMessage({ type, ...extra }, activeOrigin);
  }
  async function authorize(address) {
    const url = new URL(address);
    const callback = new URL(url.searchParams.get("redirect_uri"));
    if (
      !owner ||
      consent ||
      url.origin !== "https://discord.com" ||
      url.pathname !== "/oauth2/authorize" ||
      callback.href !== primary + "/discord/callback"
    )
      throw Error("Open Accounts inside a Shadow tab to link Discord.");
    const state = url.searchParams.get("state");
    // createTab inserts its tab synchronously before awaiting navigation.
    const old = new Set(tabs.tabsArr);
    const opening = tabs.createTab(url.href, "Link Discord", { private: true });
    const tab = tabs.tabsArr.find((t) => !old.has(t));
    if (!tab) throw Error("Could not open Discord.");
    consent = tab;
    let returned;
    tab.accountCallback = (address) => {
      const u = new URL(address);
      if (
        u.origin !== callback.origin ||
        u.pathname !== callback.pathname ||
        u.searchParams.get("state") !== state
      )
        return false;
      returned = u;
      return true;
    };
    try {
      await opening;
      const end = Date.now() + 600000;
      while (tabs.tabsArr.includes(tab) && Date.now() < end) {
        const current =
          returned || new URL(tabs.currentUrl(tab), location.href);
        if (
          current.origin === callback.origin &&
          current.pathname === callback.pathname &&
          current.searchParams.get("state") === state
        ) {
          tabs.closeTab(tabs.tabsArr.indexOf(tab), false, { remember: false });
          if (tabs.tabsArr.includes(owner))
            tabs.switchTab(tabs.tabsArr.indexOf(owner));
          notify("discord-result", {
            result: Object.fromEntries(current.searchParams),
          });
          return;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw Error("Discord linking was canceled or expired.");
    } finally {
      delete tab.accountCallback;
      consent = null;
    }
  }
  window.addEventListener("message", async (e) => {
    if (e.source !== frame?.contentWindow || e.origin !== activeOrigin) return;
    try {
      if (e.data?.type === "account-ready") {
        clearTimeout(timer);
        status.hidden = true;
        notify("theme", { theme: theme() });
      }
      if (e.data?.type === "discord-open") await authorize(e.data.url);
      if (e.data?.type === "mirror-challenge") {
        const r = await fetch("/v1/api/account/challenge", {
          method: "POST",
          cache: "no-store",
          // Behind a CDN the server sees the pull zone's origin host, not this one.
          headers: { "X-Shadow-Mirror": location.origin },
        });
        if (!r.ok) throw Error("Mirror sign-in unavailable.");
        notify("challenge-ready", await r.json());
      }
      if (e.data?.type === "mirror-grant") {
        const url = new URL(e.data.url);
        if (
          url.origin !== location.origin ||
          url.pathname !== "/v1/api/account/finish"
        )
          return;
        url.searchParams.set("tab", "1");
        const r = await fetch(url, { redirect: "error", cache: "no-store", headers: { "X-Shadow-Mirror": location.origin } });
        if (r.status !== 204)
          throw Error("Mirror sign-in expired. Reopen Accounts to reconnect.");
        notify("mirror-connected");
        window.parent.shadowAccount?.refresh();
      }
      // "Admin dashboard" on the account page: a Shadow tab, or with Shift the whole window. The
      // dashboard's routes check the mirror session themselves; this only navigates.
      if (e.data?.type === "open-admin") {
        const tabs = window.parent.tabs;
        if (e.data.fullscreen) window.top.location.href = tabs?.pagePath?.("admin") ?? "/admin.html";
        else if (tabs?.createTab) tabs.createTab("shadow://admin");
        else window.top.location.href = "/admin.html";
      }
      // Desktops needs a sign-in, or Discord linked for the perk.
      if (e.data?.type === "open-account") window.parent.tabs?.createTab("shadow://login");
      // "Get Premium" there: the page that says what it is.
      if (e.data?.type === "open-premium") (await import("/assets/js/premium.js")).openPremium(e.data.perk);
      // The account page changed something that can affect perks (roles, Discord link, sign-out).
      if (e.data?.type === "account-changed")
        window.parent.shadowAccount?.refresh();
    } catch (err) {
      notify("account-error", { message: err.message });
    }
  });
  await mount(primary);
})();
