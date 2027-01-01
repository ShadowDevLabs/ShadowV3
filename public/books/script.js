import { SettingsManager } from "../assets/js/settings_manager.js";
import { cipherText } from "../assets/js/cipher-text.js";
import { gameEmbedUrl, gameSlug, pathKey, SHELF } from "../assets/js/game-urls.js";
import { accountFavorites, getAccount, mergeAccountFavorites, setAccountFavorite } from "../assets/js/shadow-account.js";

const BASE_PATH = '/books/files/k12learning/';
const FAV_KEY = 'arcade_favorites';

const settings = new SettingsManager();

let allGames     = [];
let visible      = [];
let activeFilter = 'all';
let activeProvider = 'all';
let searchQuery  = '';
let favorites    = new Set();

async function loadFavorites() {
  const stored = await settings.get(FAV_KEY);
  favorites = new Set(Array.isArray(stored) ? stored : []);
}

async function saveFavorites() {
  await settings.set(FAV_KEY, [...favorites]);
}

function isHot(game) {
  return (game.categories || []).some(c => c.toLowerCase() === 'hot');
}

// Submodule games are relative to BASE_PATH; anything else gives an absolute
// path or a full URL, used as-is.
function resolveAsset(u) {
  return !u ? '' : /^(https?:)?\/\//i.test(u) || u.startsWith('/') ? u : BASE_PATH + u;
}

function openGameTab(game) {
  const gameUrl = resolveAsset(game.url);
  // /pages/embed/ wraps the game in a chromeless iframe and syncs the tab's
  // title/favicon. The address bar shows shadow://games/<name> for it (game-urls.js); the
  // name is the game's own unless an earlier game in the catalog already has it.
  const slug = gameSlug(game.label);
  const first = slug && allGames.find(g => gameSlug(g.label) === slug && g.url);
  const embedUrl = gameEmbedUrl(game, first === game ? slug : pathKey(game.url));

  try {
    const tabsApi = window.parent?.tabs;
    if (!tabsApi) { window.open(gameUrl, '_blank'); return; }
    tabsApi.createTab(embedUrl, game.label || undefined);
  } catch {
    window.open(gameUrl, '_blank');
  }
}

const HEART_FILLED = `<svg xmlns="http://www.w3.org/2000/svg" height="16px" viewBox="0 -960 960 960" width="16px" fill="currentColor"><path d="m480-120-58-52q-101-91-167-157T150-447.5Q111-500 95.5-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.5 90T810-447.5Q771-395 705-329T538-172l-58 52Z"/></svg>`;
const HEART_EMPTY  = `<svg xmlns="http://www.w3.org/2000/svg" height="16px" viewBox="0 -960 960 960" width="16px" fill="currentColor"><path d="m480-120-58-52q-101-91-167-157T150-447.5Q111-500 95.5-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.5 90T810-447.5Q771-395 705-329T538-172l-58 52Zm0-108q96-86 158-147.5t98-107q36-45.5 50-81t14-70.5q0-60-40-100t-100-40q-47 0-87 26.5T518-680h-76q-15-41-55-67.5T300-774q-60 0-100 40t-40 100q0 35 14 70.5t50 81q36 45.5 98 107T480-228Zm0-273Z"/></svg>`;

// Thumbnails load as blob: URLs, so the DOM has no image paths (some name the game).
const blobs = new Map();
function blobSrc(src) {
  if (!blobs.has(src)) blobs.set(src, fetch(src).then(r => r.ok ? r.blob() : Promise.reject()).then(b => URL.createObjectURL(b)));
  return blobs.get(src);
}

// No inline styles and no display:grid: the tiles are a flex row sized by this sheet (fitColumns),
// and filler elements hide under a class name made up per page load, so no fixed selector finds them.
const rnd = () => String.fromCharCode(97 + (Math.random() * 26 | 0)) + Math.random().toString(36).slice(2, 7);
const HIDE = rnd(), FLAT = rnd();
const sheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
const baseRules =
  // Out of flow and zero-size: present in the DOM, takes no space, not display:none.
  `.${HIDE}{position:absolute!important;width:0!important;height:0!important;overflow:hidden!important;clip-path:inset(50%)!important;pointer-events:none!important;opacity:0!important}` +
  // Wrappers around some tiles: their children lay out as if the wrapper weren't there.
  `.${FLAT}{display:contents}`;

// Same columns as the old repeat(auto-fill, minmax(175px, 1fr)) grid: as many 175px+ columns as fit.
function fitColumns() {
  const grid = document.getElementById('shelf');
  const cs = getComputedStyle(grid);
  const w = grid.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const gap = parseFloat(cs.columnGap) || 0;
  const min = innerWidth <= 600 ? 130 : 175;
  const cols = Math.max(1, Math.floor((w + gap) / (min + gap)));
  sheet.replaceSync(baseRules +
  // -0.01px: subpixel rounding must not push the last tile onto the next line.
  `.card{width:calc((100% - ${cols - 1} * ${gap}px) / ${cols} - 0.01px)}`);
}
fitColumns();
new ResizeObserver(fitColumns).observe(document.getElementById('shelf'));

// Random elements (some fake cards) between cards, so the grid isn't a run of identical siblings.
const DECOY_TAGS = ['a', 'a', 'div', 'span', 'section', 'i', 'b', 'p', 'aside'];
const randWord = () => Math.random().toString(36).slice(2, 4 + (Math.random() * 6 | 0));
function decoy() {
  const tag = DECOY_TAGS[Math.random() * DECOY_TAGS.length | 0];
  const el = document.createElement(tag);
  // Some look like cards, so selecting the card class or <a> children doesn't give a clean list.
  if (tag === 'a') { el.className = 'card'; el.href = '#'; }
  else if (Math.random() < 0.5) el.className = randWord();
  if (Math.random() < 0.5) el.textContent = randWord();
  el.classList.add(HIDE);
  el.setAttribute('aria-hidden', 'true');
  // Some get children of their own, so the tree isn't flat either.
  for (let n = Math.random() * 3 | 0; n > 0; n--) {
    const c = document.createElement(DECOY_TAGS[Math.random() * DECOY_TAGS.length | 0]);
    if (Math.random() < 0.5) c.textContent = randWord();
    el.appendChild(c);
  }
  return el;
}

function buildCard(game) {
  const a = document.createElement('a');
  a.className = 'card';
  a.href = '#';
  a.addEventListener('click', e => {
    e.preventDefault();
    openGameTab(game);
  });

  const ph = document.createElement('div');
  ph.className = 'card-ph';
  ph.textContent = cipherText((game.label || '??').slice(0, 2).toUpperCase());
  a.appendChild(ph);

  if (game.imageUrl) {
    const img = document.createElement('img');
    img.alt = ''; // the card's name says it, ciphered; an alt would be plain text
    blobSrc(resolveAsset(game.imageUrl)).then(u => { img.src = u; }, () => img.onerror());
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onload = () => {
      if (!img.isConnected) return;
      img.classList.add('loaded');
      img.previousElementSibling?.classList.add('hidden');
    };
    img.onerror = () => {
      if (!img.isConnected) return;
      img.remove();
    };
    a.appendChild(img);
  }

  if (isHot(game)) {
    const badge = document.createElement('div');
    badge.className = 'badge-hot';
    badge.innerHTML = `<span class="badge-hot-flame">🔥</span><span class="badge-hot-text">HOT</span>`;
    a.appendChild(badge);
  }

  const isFav = favorites.has(game.label);
  const favBtn = document.createElement('button');
  favBtn.className = 'fav-btn' + (isFav ? ' active' : '');
  favBtn.innerHTML = isFav ? HEART_FILLED : HEART_EMPTY;
  favBtn.title = 'Favorite';
  favBtn.addEventListener('click', async e => {
    e.preventDefault();
    e.stopPropagation();
    if (favorites.has(game.label)) {
      favorites.delete(game.label);
      favBtn.classList.remove('active');
      favBtn.innerHTML = HEART_EMPTY;
    } else {
      favorites.add(game.label);
      favBtn.classList.add('active');
      favBtn.innerHTML = HEART_FILLED;
    }
    await saveFavorites();
    syncFavorite(game, favorites.has(game.label));
    if (activeFilter === 'favorites') applyFilters();
  });
  a.appendChild(favBtn);

  const overlay = document.createElement('div');
  overlay.className = 'card-overlay';
  overlay.innerHTML =
    '<div class="card-play"><svg width="13" height="13" fill="currentColor" viewBox="0 0 24 24"><path d="M5 3l14 9-14 9V3z"/></svg></div>';
  // Names come from data, so text, not markup; ciphered like the page's own text.
  const name = document.createElement('div');
  name.className = 'card-name';
  name.textContent = cipherText(game.label);
  overlay.appendChild(name);

  const cats = (game.categories || []).filter(c => c.toLowerCase() !== 'hot');
  if (cats.length) {
    const ct = document.createElement('div');
    ct.className = 'card-cats';
    ct.textContent = cipherText(cats.slice(0, 2).join(' · '));
    overlay.appendChild(ct);
  }

  a.appendChild(overlay);
  return a;
}

// Windowed rendering: with ~900 games, building every card at once janks on weak hardware.
// Render in batches and load more as the user nears the bottom.
const BATCH = 60;
let rendered = 0;
let sentinel = null;
let io = null;

function renderMore() {
  const grid = document.getElementById('shelf');
  if (rendered >= visible.length) return;
  const frag = document.createDocumentFragment();
  const end = Math.min(rendered + BATCH, visible.length);
  for (let i = rendered; i < end; i++) {
    // Some cards sit inside a random wrapper, one or two deep, so they aren't all direct children.
    let node = buildCard(visible[i]);
    for (let d = Math.random() < 0.35 ? 1 + (Math.random() * 2 | 0) : 0; d > 0; d--) {
      const w = document.createElement(['div', 'span', 'section', 'article', 'li'][Math.random() * 5 | 0]);
      w.className = FLAT;
      w.appendChild(node);
      node = w;
    }
    frag.appendChild(node);
    for (let n = 1 + (Math.random() * 3 | 0); n > 0; n--) frag.appendChild(decoy());
  }
  rendered = end;
  grid.insertBefore(frag, sentinel);
  // Re-arm: if the sentinel is still on screen, this fires again and keeps
  // filling until the viewport is covered or every game is rendered.
  if (rendered < visible.length) { io.unobserve(sentinel); io.observe(sentinel); }
}

function renderVisible() {
  const grid = document.getElementById('shelf');
  [...grid.children].forEach(c => { if (c !== sentinel && !c.classList.contains('empty')) c.remove(); });
  rendered = 0;
  if (!sentinel) {
    sentinel = document.createElement('div');
    sentinel.className = 'shelf-end';
    io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) renderMore();
    }, { rootMargin: '800px' });
  }
  grid.appendChild(sentinel); // keep it last
  io.observe(sentinel);
  renderMore();

  let emptyMsg = grid.querySelector('.empty');
  if (visible.length === 0) {
    if (!emptyMsg) {
      emptyMsg = document.createElement('div');
      emptyMsg.className = 'empty';
      emptyMsg.innerHTML = '<strong>NO RESULTS</strong>Try a different search or filter';
      grid.appendChild(emptyMsg);
    }
    emptyMsg.hidden = false;
  } else if (emptyMsg) {
    emptyMsg.hidden = true;
  }
}

// Where a game comes from, read off its address: gn/33.html, /books/shelf/seraph/…
const PROVIDERS = { arsenic: 'Arsenic', echo: 'Echo', gn: 'GN Math', gnmath: 'GN Math', seraph: 'Seraph', truffled: 'Truffled', ugs: 'UGS', ckv: 'CKV' };
const providerOf = (game) => PROVIDERS[pathKey(game.url).replace(/^shelf\//, '').split('/')[0]];

function applyFilters() {
  const q = searchQuery.toLowerCase();

  // Games are fetched when they're opened, so say so while there's no connection.
  const notice = document.getElementById('offlineNotice');
  if (notice) notice.hidden = navigator.onLine;

  let filtered = allGames.filter(g => {
    if (activeProvider !== 'all' && providerOf(g) !== activeProvider) return false;
    const searchOk = !q || g.label.toLowerCase().includes(q);
    if (activeFilter === 'favorites') return favorites.has(g.label) && searchOk;
    const catOk = activeFilter === 'all' ||
      (g.categories || []).some(c => c.toLowerCase() === activeFilter);
    return catOk && searchOk;
  });

  if (activeFilter !== 'favorites' && !q) {
    const hot  = filtered.filter(g => isHot(g));
    const rest = filtered.filter(g => !isHot(g));
    visible = [...hot, ...rest];
  } else {
    visible = filtered;
  }

  document.getElementById('countDisplay').textContent =
    `${visible.length} item${visible.length !== 1 ? 's' : ''}`;

  renderVisible();
}

function buildChoices(id, className, all, names, onPick) {
  const container = document.getElementById(id);
  ['all', ...names].forEach(name => {
    const btn = document.createElement('button');
    btn.className   = className + (name === 'all' ? ' active' : '');
    btn.setAttribute('aria-pressed', name === 'all');
    if (name === 'favorites') {
      btn.innerHTML = `<span class="pill-heart">${HEART_FILLED}</span> Favorites`;
    } else {
      btn.textContent = name === 'all' ? all : cipherText(name);
    }
    btn.addEventListener('click', () => {
      onPick(name, btn);
      [...container.children].forEach(p => {
        p.classList.toggle('active', p === btn);
        p.setAttribute('aria-pressed', p === btn);
      });
      applyFilters();
    });
    container.appendChild(btn);
  });
}

function buildFilters(games) {
  const cats = new Set(games.flatMap(g => g.categories || []).map(c => c.toLowerCase()));
  cats.delete('hot');
  buildChoices('filters', 'pill', 'All', ['favorites', ...[...cats].sort()], name => { activeFilter = name; });
  // Not a <select>: its popup can't be relied on to draw the ciphered names in the page's font.
  const menu = document.getElementById('providerMenu'), label = menu.querySelector('summary');
  buildChoices('providers', 'menu-choice', 'All providers', [...new Set(Object.values(PROVIDERS))], (name, btn) => {
    activeProvider = name;
    menu.open = false;
    label.textContent = btn.textContent;
    label.focus();
  });
  document.addEventListener('click', e => { if (!menu.contains(e.target)) menu.open = false; });
  menu.addEventListener('keydown', e => { if (e.key === 'Escape') { menu.open = false; label.focus(); } });
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Favorites are kept locally by name (arcade_favorites) and, when signed in to a Shadow account,
// on the account by game path, so they follow the player to other mirrors.
let account = null;
const gameKeyOf = (game) => (game.url.startsWith(SHELF) ? game.url.slice('/books/'.length) : /^[a-z]+:|^\//i.test(game.url) ? '' : game.url);

function syncFavorite(game, on) {
  const key = gameKeyOf(game);
  if (!key || !account?.enabled) return;
  if (account.signedIn) setAccountFavorite(key, game.label, on);
  else if (on) try { window.top.shadowPrompts?.accountNudge('favorite', game.label); } catch {}
}

async function syncAccountFavorites() {
  account = await getAccount();
  if (!account.signedIn) return;
  const byKey = new Map(allGames.map(g => [gameKeyOf(g), g]));
  const remote = (await accountFavorites()) ?? [];
  const remoteKeys = new Set(remote.map(f => f.game));
  const missing = allGames.filter(g => favorites.has(g.label) && gameKeyOf(g) && !remoteKeys.has(gameKeyOf(g)));
  if (missing.length) await mergeAccountFavorites(missing.map(g => ({ game: gameKeyOf(g), label: g.label })));
  let added = false;
  for (const f of remote) {
    const g = byKey.get(f.game);
    if (g && !favorites.has(g.label)) { favorites.add(g.label); added = true; }
  }
  if (added) {
    await saveFavorites();
    applyFilters();
  }
}

async function init() {
  await loadFavorites();
  try {
    // Served deflated (index.js: /books/data) so the names don't cross the network as text.
    const data = await fetch('data').then(r => new Response(r.body.pipeThrough(new DecompressionStream('deflate-raw'))).json());
    allGames = data.games.filter(g => g.label !== 'Request Games');
    document.getElementById('loading').hidden = true;
    document.getElementById('shelf').hidden = false;
    fitColumns();
    buildFilters(allGames);
    visible = allGames;
    applyFilters();
    document.getElementById('searchInput').addEventListener('input',
      debounce(e => { searchQuery = e.target.value; applyFilters(); }, 150));
    window.addEventListener('online', applyFilters);
    window.addEventListener('offline', applyFilters);
    syncAccountFavorites().catch(() => {});
  } catch {
    document.getElementById('loading').innerHTML =
      '<div class="empty"><strong>ERROR</strong>Could not load the list</div>';
  }
}

init();