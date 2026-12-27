// Home: invites signed-out visitors to make a Shadow account; welcomes members back with their
// top game, one click from playing it.
import { getPremium, openPremium } from "/assets/js/premium.js";
import { getAccount, openAccount, playtime } from "/assets/js/shadow-account.js";

const box = document.getElementById("account");
const PERSON =
  '<svg viewBox="0 -960 960 960"><path d="M480-480q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 66-47 113t-113 47ZM160-160v-112q0-34 17.5-62.5T224-378q62-31 126-46.5T480-440q66 0 130 15.5T736-378q29 15 46.5 43.5T800-272v112H160Z"/></svg>';
const el = (tag, text, cls) => Object.assign(document.createElement(tag), text == null ? {} : { textContent: text }, cls ? { className: cls } : {});

const account = await getAccount();
if (account.enabled) {
  const avatar = el("div", null, "avatar");
  const text = el("div", null, "text");
  if (account.signedIn) {
    avatar.textContent = (account.name || "?")[0];
    const top = account.topGame;
    text.append(
      el("strong", `Welcome back, ${account.name || "friend"}`),
      el("span", top ? `Top game: ${top.label || top.game} · ${playtime(top.seconds)}` : "Your favorites and settings follow you to every Shadow mirror."),
    );
    box.append(avatar, text);
    if (top) {
      const play = el("button", "Play");
      // shadow://games/<path> resolves to the game through the catalog (game-urls.js).
      play.addEventListener("click", () => parent.tabs?.createTab("shadow://games/" + top.game.replace(/\/index\.html?$|\.html?$/i, "")));
      box.append(play);
    } else {
      const games = el("button", "Games");
      games.addEventListener("click", () => parent.tabs?.createTab("shadow://books"));
      box.append(games);
    }
  } else {
    avatar.innerHTML = PERSON;
    text.append(el("strong", "Make a free Shadow account"), el("span", "Save favorite games, see your most played, and sync settings across mirrors."));
    const join = el("button", "Sign up");
    join.addEventListener("click", openAccount);
    box.append(avatar, text, join);
  }
  box.hidden = false;
}

// What Premium has, for whoever doesn't have it.
const premium = await getPremium();
if (premium.perks?.length && !premium.owned) {
  const card = document.getElementById("premium");
  const avatar = el("div", null, "avatar");
  avatar.innerHTML = '<svg viewBox="0 -960 960 960"><path d="m233-80 65-281L80-550l288-25 112-265 112 265 288 25-218 189 65 281-247-149L233-80Z"/></svg>';
  const text = el("div", null, "text");
  const next = premium.perks.find((p) => !p.have);
  text.append(el("strong", "Shadow Premium"), el("span", premium.price ? `${next.heading} and more, ${premium.price}` : `${next.heading} and more`));
  const more = el("button", "See Premium");
  more.addEventListener("click", () => openPremium());
  card.append(avatar, text, more);
  card.hidden = false;
}
