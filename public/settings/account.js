// Settings: the Shadow Account chip (top right of every page), the Account item in the sidebar, and
// Sync → "Sync with my Shadow account".
import { getAccount, openAccount, playtime } from "/assets/js/shadow-account.js";
import { SettingsManager } from "/assets/js/settings_manager.js";

const chip = document.getElementById("account-chip");
const menu = document.getElementById("account-menu");
const PERSON =
  '<svg viewBox="0 -960 960 960"><path d="M480-480q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 66-47 113t-113 47ZM160-160v-112q0-34 17.5-62.5T224-378q62-31 126-46.5T480-440q66 0 130 15.5T736-378q29 15 46.5 43.5T800-272v112H160Z"/></svg>';

const account = await getAccount();
let reachable = account.enabled;
if (reachable && !account.signedIn) {
  // The login site has to answer before we offer to sign in there.
  try {
    const config = await (await fetch("/v1/api/account/enabled", { cache: "no-store" })).json();
    const { probe } = await import("/v1/api/account/probe.js");
    reachable = (await probe(config.primary)) || (await probe(config.fallback));
  } catch {
    reachable = false;
  }
}

if (reachable) {
  const avatar = document.getElementById("account-avatar");
  const name = document.getElementById("account-name");
  const sub = document.getElementById("account-sub");
  if (account.signedIn) {
    avatar.textContent = (account.name || "?")[0];
    name.textContent = account.name || "My Account";
    const top = account.topGame;
    sub.textContent = top ? `Top game: ${top.label || top.game} · ${playtime(top.seconds)}` : "Signed in";
    chip.title = "Manage your Shadow account";
  } else {
    avatar.innerHTML = PERSON;
    name.textContent = "Sign in";
    sub.textContent = "Sync across mirrors";
    chip.title = "Sign in or make a free Shadow account";
  }
  chip.addEventListener("click", openAccount);
  menu.addEventListener("click", openAccount);
  chip.hidden = false;
  menu.hidden = false;
}

// Sync with my Shadow account: shown wherever accounts exist; on unless switched off.
if (account.enabled) {
  const settings = new SettingsManager();
  const section = document.getElementById("syncAccountSection");
  const toggle = document.getElementById("syncAccountSwitch");
  toggle.checked = (await settings.get("sync-with-account")) !== false;
  section.hidden = false;
  toggle.addEventListener("change", async () => {
    await settings.set("sync-with-account", toggle.checked);
    const sync = window.top?.shadowSync;
    await sync?.checkAccount?.().catch(() => {});
    sync?.emit?.();
  });
}

// Home Relay (shadow://relay), where this mirror's account service offers it.
fetch("/v1/api/account/enabled", { cache: "no-store" })
  .then((r) => (r.ok ? r.json() : {}))
  .then((c) => (document.getElementById("homeRelaySection").hidden = !(c.enabled && c.home)))
  .catch(() => {});
document.getElementById("homeRelayOpen").addEventListener("click", () => window.top?.tabs?.createTab("shadow://relay"));
