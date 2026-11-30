// shadow://roblox. The work happens in the shell (assets/js/roblox.js), as the signed-in user;
// this page only draws it. Class names via className/classList and ids via getElementById, so
// the UI obfuscation renames them.
import { bindDesktopJoin } from "/assets/js/roblox-risk.js";

const roblox = (() => {
  try {
    return parent !== window ? parent.tabs?.roblox : null;
  } catch {
    return null;
  }
})();

const accountEl = document.getElementById("account");
const signinCard = document.getElementById("signinCard");
const rows = document.getElementById("rows");
const errorEl = document.getElementById("error");
const search = document.getElementById("search");
const directForm = document.getElementById("directForm");
const directInput = document.getElementById("directInput");

const compact = new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 });
let signedIn = false;

function showError(text) {
  errorEl.textContent = text;
  errorEl.hidden = !text;
}

// ---------------------------------------------------------------- account

function renderAccount(account) {
  accountEl.textContent = "";
  signedIn = !!account;
  signinCard.hidden = signedIn;
  if (!account) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rb-btn rb-btn-primary";
    button.textContent = "Sign in";
    button.addEventListener("click", signIn);
    accountEl.append(button);
    return;
  }
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "rb-chip";
  chip.title = "Your Roblox account";
  const img = document.createElement("img");
  img.className = "rb-avatar";
  img.alt = "";
  img.referrerPolicy = "no-referrer";
  if (account.avatar) loadImage(img, account.avatar);
  const names = document.createElement("span");
  names.className = "rb-names";
  const display = document.createElement("strong");
  display.textContent = account.displayName || account.name;
  const handle = document.createElement("small");
  handle.textContent = `@${account.name}`;
  names.append(display, handle);
  chip.append(img, names);
  chip.addEventListener("click", () => roblox.manageAccount());
  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "rb-icon-btn";
  refresh.title = "Switched accounts? Check again";
  refresh.setAttribute("aria-label", "Check sign-in again");
  refresh.innerHTML = '<svg viewBox="0 -960 960 960" aria-hidden="true"><path d="M480-160q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720-690v-110h80v280H520v-80h168q-32-56-87.5-88T480-720q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z"/></svg>';
  refresh.addEventListener("click", () => loadAccount(true));
  accountEl.append(chip, refresh);
}

async function loadAccount(fresh = false) {
  try {
    renderAccount(await roblox.account({ fresh }));
  } catch (e) {
    renderAccount(null);
    showError(`Couldn't reach Roblox: ${e.message}. Check your connection, then reload.`);
  }
}

function signIn() {
  roblox.signIn();
  // Back on this tab after signing in: look again.
  const recheck = () => {
    if (document.visibilityState !== "visible") return;
    document.removeEventListener("visibilitychange", recheck);
    roblox.forget();
    loadAccount(true).then(() => signedIn && loadRows());
  };
  document.addEventListener("visibilitychange", recheck);
}

document.getElementById("signinButton").addEventListener("click", signIn);

// ---------------------------------------------------------------- cards

/** Roblox's image CDN straight from the browser; through the proxy if the network blocks it. */
function loadImage(img, url) {
  img.referrerPolicy = "no-referrer";
  img.addEventListener(
    "error",
    () => {
      const proxied = roblox.image(url);
      if (proxied && img.src !== proxied) img.src = proxied;
    },
    { once: true },
  );
  img.src = url;
}

function card(game) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "rb-card";
  el.title = `Play ${game.name}`;
  el.dataset.universe = game.universeId;
  const art = document.createElement("div");
  art.className = "rb-art";
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  art.append(img);
  const play = document.createElement("span");
  play.className = "rb-play";
  play.setAttribute("aria-hidden", "true");
  play.innerHTML = '<svg viewBox="0 -960 960 960"><path d="M320-200v-560l440 280-440 280Z"/></svg>';
  art.append(play);
  const name = document.createElement("span");
  name.className = "rb-name";
  name.textContent = game.name;
  const meta = document.createElement("span");
  meta.className = "rb-meta";
  const votes = game.up + game.down;
  const parts = [];
  if (votes > 0) parts.push(`${Math.round((game.up / votes) * 100)}% liked`);
  if (game.players != null) parts.push(`${compact.format(game.players)} playing`);
  meta.textContent = parts.join(" · ");
  el.append(art, name, meta);
  el.addEventListener("click", () => playGame(game));
  return el;
}

async function fillIcons(container, games) {
  try {
    const icons = await roblox.icons(games.map((g) => g.universeId));
    for (const el of container.querySelectorAll("[data-universe]")) {
      const url = icons.get(Number(el.dataset.universe));
      const img = el.querySelector("img");
      if (url && img) {
        img.addEventListener("load", () => img.classList.add("rb-loaded"), { once: true });
        loadImage(img, url);
      }
    }
  } catch {}
}

function row(title, games, { grid = false } = {}) {
  const section = document.createElement("section");
  section.className = "rb-row";
  const head = document.createElement("h2");
  head.textContent = title;
  const list = document.createElement("div");
  list.className = grid ? "rb-grid" : "rb-strip";
  for (const g of games) list.append(card(g));
  section.append(head, list);
  fillIcons(list, games);
  return section;
}

function skeletonRows(n = 3) {
  rows.textContent = "";
  for (let i = 0; i < n; i++) {
    const section = document.createElement("section");
    section.className = "rb-row";
    const head = document.createElement("div");
    head.className = "rb-skeleton rb-skeleton-title";
    const list = document.createElement("div");
    list.className = "rb-strip";
    for (let j = 0; j < 7; j++) {
      const ghost = document.createElement("div");
      ghost.className = "rb-skeleton rb-skeleton-card";
      list.append(ghost);
    }
    section.append(head, list);
    rows.append(section);
  }
}

async function loadRows() {
  skeletonRows();
  try {
    const sorts = await roblox.sorts();
    rows.textContent = "";
    for (const sort of sorts.slice(0, 8)) rows.append(row(sort.title, sort.games.slice(0, 30)));
    if (!sorts.length) showError("Roblox didn't send any experiences. Try reloading.");
  } catch (e) {
    rows.textContent = "";
    showError(`Couldn't load experiences: ${e.message}.`);
  }
}

// ---------------------------------------------------------------- search & play

let searchTimer;
search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = search.value.trim();
  searchTimer = setTimeout(async () => {
    if (!q) return loadRows();
    skeletonRows(1);
    try {
      const results = await roblox.search(q);
      rows.textContent = "";
      if (!results.length) showError(`No experiences match “${q}”.`);
      else {
        showError("");
        rows.append(row(`Results for “${q}”`, results.slice(0, 40), { grid: true }));
      }
    } catch (e) {
      rows.textContent = "";
      showError(`Search failed: ${e.message}.`);
    }
  }, 300);
});

/** A place id from "123", "roblox.com/games/123/Name" or "...?placeId=123". */
function placeIdFrom(text) {
  const value = text.trim();
  if (/^\d{1,19}$/.test(value)) return value;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (!/(^|\.)roblox\.com$/.test(url.hostname)) return null;
    return url.searchParams.get("placeId") || url.pathname.match(/\/games\/(\d+)/)?.[1] || null;
  } catch {
    return null;
  }
}

directForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const id = placeIdFrom(directInput.value);
  if (!id) return showError("That isn't a Roblox game link or place ID.");
  showError("");
  roblox.play(id);
});

function playGame(game) {
  if (!game.placeId) return showError("Roblox didn't say how to start that experience.");
  roblox.play(game.placeId);
}

document.getElementById("connectionSettings").addEventListener("click", (e) => {
  e.preventDefault();
  try {
    parent.tabs.createTab("shadow://settings#advanced");
  } catch {}
});

// Desktop join (assets/js/roblox-join.js): off until the user accepts the risk notice.
try {
  if (parent.tabs?.settings) bindDesktopJoin(document.getElementById("desktopJoin"), parent.tabs.settings, parent.shadowUI);
  else document.getElementById("desktopJoin").closest("label").hidden = true;
} catch {
  document.getElementById("desktopJoin").closest("label").hidden = true;
}

// ---------------------------------------------------------------- start

if (!roblox) {
  accountEl.textContent = "";
  showError("Open this page inside Shadow to play Roblox.");
} else {
  loadAccount();
  loadRows();
}
try {
  parent.updateOmni();
  parent.setTab();
} catch {}
