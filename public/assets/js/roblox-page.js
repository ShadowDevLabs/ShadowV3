// shadow://roblox. The work happens in the shell (assets/js/roblox.js), as the signed-in user;
// this page only draws it. Class names via className/classList and ids via getElementById, so
// the UI obfuscation renames them.
//
// What it showed last time is drawn at once and replaced when Roblox answers. Pictures are looked up
// per row, when the row comes near the screen.
import { bindDesktopJoin } from "/assets/js/roblox-risk.js";

const roblox = (() => {
  try {
    return parent !== window ? parent.tabs?.roblox : null;
  } catch {
    return null;
  }
})();

const accountEl = document.getElementById("account");
const signinButton = document.getElementById("signinButton");
const hero = document.getElementById("hero");
const heroArt = document.getElementById("heroArt");
const heroPlay = document.getElementById("heroPlay");
const heroSave = document.getElementById("heroSave");
const heroDots = document.getElementById("heroDots");
const rows = document.getElementById("rows");
const errorEl = document.getElementById("error");
const search = document.getElementById("search");
const cardTemplate = document.getElementById("cardTemplate");
const factsTemplate = document.getElementById("factsTemplate");
const rowTemplate = document.getElementById("rowTemplate");
const accountTemplate = document.getElementById("accountTemplate");

const ROW = 24; // games in a row; its title opens the rest
const compact = new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 });
let signedIn = false;
let sorts = [];
let chosen = null; // the category shown alone, by title

function showError(text) {
  errorEl.textContent = text;
  errorEl.hidden = !text;
}

// ---------------------------------------------------------------- account

function renderAccount(account) {
  signedIn = !!account;
  signinButton.hidden = signedIn;
  accountEl.textContent = "";
  if (!account) return;
  const menu = accountTemplate.content.firstElementChild.cloneNode(true);
  if (account.avatar) loadImage(menu.querySelector("img"), account.avatar);
  menu.querySelector("strong").textContent = account.displayName || account.name;
  menu.querySelector("small").textContent = `@${account.name}`;
  const open = (action) => () => {
    menu.open = false;
    recheck = true; // signing out happens on Roblox's pages
    action();
  };
  menu.querySelector(".rb-profile").addEventListener("click", open(() => roblox.profile(account.id)));
  menu.querySelector(".rb-manage").addEventListener("click", open(() => roblox.manageAccount()));
  accountEl.append(menu);
}
document.addEventListener("click", (e) => {
  const menu = accountEl.firstElementChild;
  if (menu?.open && !menu.contains(e.target)) menu.open = false;
});

async function loadAccount(fresh = false) {
  try {
    renderAccount(await roblox.account({ fresh }));
    if (signedIn) roblox.prepareEngine();
  } catch (e) {
    renderAccount(null);
    showError(`Couldn't reach Roblox: ${e.message}. Check your connection, then reload.`);
  }
}

// Back on this tab after signing in (or switching accounts): look again. Shadow hides a tab's frame,
// which this page's visibilitychange doesn't report.
let recheck = false;
let away = false;
new IntersectionObserver((entries) => {
  if (!entries.at(-1).isIntersecting) return void (away = true);
  if (!away) return;
  away = false;
  drawOwn();
  if (!recheck) return;
  const before = signedIn;
  roblox.forget();
  loadAccount(true).then(() => {
    if (!signedIn && !before) return; // still signing in, maybe: again next time
    recheck = false;
    loadRows();
  });
}).observe(document.documentElement);

signinButton.addEventListener("click", () => {
  recheck = true;
  roblox.signIn();
});

// ---------------------------------------------------------------- games

/** Roblox's image CDN straight from the browser; through the proxy if the network blocks it. */
function loadImage(img, url) {
  img.referrerPolicy = "no-referrer";
  img.onload = () => img.classList.add("rb-loaded");
  img.onerror = async () => {
    img.onerror = null;
    const proxied = await roblox.image(url).catch(() => "");
    if (proxied) img.src = proxied;
  };
  img.src = url;
}

/** Share of likes and people playing, with their icons. `live`: the player count is current. */
function facts(el, game, { live = true, words = false } = {}) {
  const votes = game.up + game.down;
  el.replaceChildren(factsTemplate.content.cloneNode(true));
  const fill = (part, text) => (text ? (part.lastElementChild.textContent = text) : part.remove());
  const players = live && game.players != null ? compact.format(game.players) : "";
  fill(el.querySelector(".rb-likes"), votes > 0 ? `${Math.round((game.up / votes) * 100)}%` : "");
  fill(el.querySelector(".rb-players"), players && words ? `${players} playing` : players);
}

function playGame(game) {
  if (!game.placeId) return showError("Roblox didn't say how to start that game.");
  showError("");
  roblox.play(game.placeId, game);
}

function card(game, live) {
  const el = cardTemplate.content.firstElementChild.cloneNode(true);
  el.title = `Play ${game.name}`;
  el.querySelector(".rb-name").textContent = game.name;
  facts(el.querySelector(".rb-facts"), game, { live });
  el.addEventListener("click", () => playGame(game));
  return el;
}

async function fillIcons(cards, games) {
  const icons = await roblox.icons(games.map((g) => g.universeId));
  games.forEach((game, i) => {
    const url = icons.get(game.universeId);
    if (url) loadImage(cards[i].querySelector("img"), url);
  });
}

// Pictures for a row once it's within a screen of being seen.
const wanted = new WeakMap();
const nearby = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      nearby.unobserve(target);
      wanted.get(target)?.();
    }
  },
  { rootMargin: "400px 0px" },
);

/** `grid`: all of it, wrapped. `opens`: the title shows the category in full. `live`: see facts(). */
function row({ title, games }, { grid = false, opens = !grid, live = true } = {}) {
  const section = rowTemplate.content.firstElementChild.cloneNode(true);
  const strip = section.querySelector(".rb-strip");
  const more = section.querySelector(".rb-more");
  const arrows = [section.querySelector(".rb-prev"), section.querySelector(".rb-next")];
  more.firstElementChild.textContent = title;
  more.disabled = !opens;
  if (opens) more.addEventListener("click", () => choose(title));
  if (grid) {
    strip.classList.add("rb-grid");
    for (const arrow of arrows) arrow.hidden = true;
  } else {
    arrows.forEach((arrow, i) => arrow.addEventListener("click", () => strip.scrollBy({ left: (i ? 1 : -1) * strip.clientWidth, behavior: "smooth" })));
    // A short row (games played before) may fit: nothing to scroll then.
    if (!opens) new ResizeObserver(() => arrows.forEach((arrow) => (arrow.hidden = strip.scrollWidth <= strip.clientWidth))).observe(strip);
  }
  const shown = grid ? games : games.slice(0, ROW);
  const cards = shown.map((game) => card(game, live));
  strip.append(...cards);
  wanted.set(section, () => fillIcons(cards, shown));
  nearby.observe(section);
  return section;
}

function ghosts(count = 2) {
  rows.replaceChildren(
    ...Array.from({ length: count }, () => {
      const section = rowTemplate.content.firstElementChild.cloneNode(true);
      section.querySelector(".rb-row-head").textContent = "";
      for (let i = 0; i < 6; i++) {
        const ghost = cardTemplate.content.firstElementChild.cloneNode(true);
        ghost.classList.add("rb-ghost");
        ghost.disabled = true;
        section.querySelector(".rb-strip").append(ghost);
      }
      return section;
    }),
  );
}

// The featured games: the first of each category, taking turns.
let featured = [];
let slide = 0;

function drawHero() {
  const games = [];
  for (const sort of sorts) {
    const game = sort.games.find((g) => !games.some((other) => other.universeId === g.universeId));
    if (game && games.length < 4) games.push(game);
  }
  const same = games.map((g) => g.universeId).join() === featured.map((f) => f.game.universeId).join();
  if (same) games.forEach((game, i) => (featured[i].game = game));
  else {
    slide = 0;
    featured = games.map((game) => ({ game, art: null }));
    heroArt.textContent = "";
    heroDots.replaceChildren(
      ...games.map((game, i) => {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = "rb-dot";
        dot.title = game.name;
        dot.setAttribute("aria-label", `Show ${game.name}`);
        dot.append(document.createElement("i"));
        dot.addEventListener("click", () => showSlide(i));
        return dot;
      }),
    );
  }
  if (featured.length) showSlide(slide);
}

function picture(className) {
  const img = document.createElement("img");
  img.className = className;
  img.alt = "";
  img.decoding = "async";
  return img;
}

/** Slide `i`'s picture, loaded the first time: out of focus and in focus. */
function slideArt(i) {
  const it = featured[i];
  if (it.art) return it.art;
  it.art = document.createElement("div");
  it.art.className = "rb-slide";
  it.art.append(picture("rb-blur"), picture("rb-sharp"));
  heroArt.append(it.art);
  const shown = [...it.art.children];
  roblox.artwork(it.game.universeId).then((url) => url && shown.forEach((img) => loadImage(img, url)));
  return it.art;
}

function showSlide(i) {
  slide = i;
  const { game } = featured[i];
  const art = slideArt(i);
  for (const other of featured) other.art?.classList.toggle("rb-now", other.art === art);
  [...heroDots.children].forEach((dot, n) => {
    dot.classList.toggle("rb-on", n === i);
    dot.setAttribute("aria-current", String(n === i));
  });
  document.getElementById("heroName").textContent = game.name;
  facts(document.getElementById("heroFacts"), game, { words: true });
  heroPlay.hidden = heroSave.hidden = false;
  drawSave();
}

function drawSave() {
  const saved = roblox.isSaved(featured[slide].game);
  heroSave.classList.toggle("rb-on", saved);
  heroSave.setAttribute("aria-pressed", String(saved));
  heroSave.title = saved ? "Remove from saved games" : "Save this game";
}

heroPlay.addEventListener("click", () => playGame(featured[slide].game));
heroSave.addEventListener("click", () => {
  roblox.toggleSaved(featured[slide].game);
  drawSave();
  drawOwn();
});

// The current dot has filled up (roblox.css): the next game's turn. A page that isn't shown, or a card
// that's pointed at, doesn't fill it.
heroDots.addEventListener("animationend", () => {
  showSlide((slide + 1) % featured.length);
  slideArt((slide + 1) % featured.length); // ready for its turn
});

/** Games played and saved here, after the first category. */
const own = document.createElement("div");
function drawOwn() {
  const mine = [
    { title: "Jump back in", games: roblox.recent() },
    { title: "Saved games", games: roblox.saved() },
  ];
  own.replaceChildren(...mine.filter(({ games }) => games.length).map((it) => row(it, { opens: false, live: false })));
}

function choose(title) {
  chosen = title;
  drawGames();
  scrollTo(0, 0);
}

/** The rows, or one category in full. */
function drawGames() {
  const only = sorts.find((sort) => sort.title === chosen);
  if (!only) chosen = null;
  hero.hidden = !!only;
  if (only) {
    const all = row(only, { grid: true });
    const back = all.querySelector(".rb-back");
    back.hidden = false;
    back.addEventListener("click", () => choose(null));
    return rows.replaceChildren(all);
  }
  drawHero();
  drawOwn();
  const [first, ...rest] = sorts.map((sort) => row(sort));
  rows.replaceChildren(first, own, ...rest);
}

async function loadRows() {
  if (!sorts.length) {
    sorts = roblox.savedSorts();
    sorts.length ? drawGames() : ghosts();
  }
  try {
    const fresh = await roblox.sorts();
    if (!fresh.length) throw new Error("Roblox didn't send any games");
    // The same games as on screen: nothing to redraw.
    const same = JSON.stringify(fresh.map((s) => s.games.map((g) => g.universeId))) === JSON.stringify(sorts.map((s) => s.games.map((g) => g.universeId)));
    sorts = fresh;
    if (!same && !search.value.trim()) drawGames();
  } catch (e) {
    if (sorts.length) return; // last time's games are still good to play
    rows.replaceChildren();
    showError(`Couldn't load games: ${e.message}. Try reloading.`);
  }
}

// ---------------------------------------------------------------- search & play

/** A place id from "123", "roblox.com/games/123/Name" or "...?placeId=123". */
function placeIdFrom(text) {
  const value = text.trim();
  if (/^\d{3,19}$/.test(value)) return value;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (!/(^|\.)roblox\.com$/.test(url.hostname)) return null;
    return url.searchParams.get("placeId") || url.pathname.match(/\/games\/(\d+)/)?.[1] || null;
  } catch {
    return null;
  }
}

let searchTimer;
let searches = 0;
async function runSearch() {
  const q = search.value.trim();
  const turn = ++searches;
  showError("");
  if (!q) return sorts.length ? drawGames() : loadRows();
  hero.hidden = true;
  if (placeIdFrom(q)) {
    const hint = document.createElement("p");
    hint.className = "rb-hint";
    hint.textContent = "Press Enter to play this game.";
    return rows.replaceChildren(hint);
  }
  ghosts(1);
  try {
    const games = await roblox.search(q);
    if (turn !== searches) return; // typed on since
    rows.replaceChildren();
    if (games.length) rows.append(row({ title: `Results for “${q}”`, games: games.slice(0, 40) }, { grid: true }));
    else showError(`No games match “${q}”.`);
  } catch (e) {
    if (turn !== searches) return;
    rows.replaceChildren();
    showError(`Search failed: ${e.message}.`);
  }
}
search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 300);
});
document.getElementById("searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(searchTimer);
  const id = placeIdFrom(search.value);
  if (id) roblox.play(id);
  else runSearch();
});

// "/" goes to the search box, as on roblox.com.
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input")) return;
  e.preventDefault();
  search.focus();
});

// Desktop join (src/client/roblox-join.js): off until the user accepts the risk notice.
// Shown unless the server turned STomp off, which the shell knows once its proxy is up.
async function showDesktopJoin() {
  await roblox.tabs.ensureStomp();
  if (!roblox.tabs.desktopJoinAvailable) return;
  await bindDesktopJoin(document.getElementById("desktopJoin"), roblox.tabs.settings, parent.shadowUI);
  document.getElementById("desktopJoinRow").hidden = false;
}

// ---------------------------------------------------------------- start

if (!roblox) {
  hero.hidden = true;
  showError("Open this page inside Shadow to play Roblox.");
} else {
  loadRows();
  loadAccount();
  showDesktopJoin().catch((e) => console.warn("[roblox] desktop join setting", e));
}
try {
  parent.updateOmni();
  parent.setTab();
} catch {}
