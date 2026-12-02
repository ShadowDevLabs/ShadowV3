// Settings → General: the Shadow Account card, and the Account item in the sidebar.
import { getAccount, openAccount, playtime } from "/assets/js/shadow-account.js";

const card = document.getElementById("account-card");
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
  const button = document.getElementById("account-button");
  if (account.signedIn) {
    card.classList.add("signed-in");
    avatar.textContent = (account.name || "?")[0];
    name.textContent = account.name || "Signed in";
    const top = account.topGame;
    sub.textContent = top
      ? `Top game: ${top.label || top.game} · ${playtime(top.seconds)}. Settings and favorites sync to your account.`
      : "Settings and favorite games sync to your account.";
    button.textContent = "Manage";
  } else {
    avatar.innerHTML = PERSON;
  }
  button.addEventListener("click", openAccount);
  menu.addEventListener("click", openAccount);
  card.hidden = false;
  menu.hidden = false;
}
