// shadow://store: a storefront over the extension runtime. Catalog entries install from the Web Store
// via /v1/api/crx/:id; "Add by URL / ID" handles anything not listed.

const $ = (id) => document.getElementById(id);

let catalog = [];
let activeCategory = "All";
let query = "";

// Where each category's live listing comes from: a Web Store category, or a search where the store
// has none that fits. Categories only the store has follow the curated ones.
const LIVE = {
  "Ad Blockers": { q: "ad blocker" },
  Appearance: { q: "dark theme" },
  Developer: { cat: "productivity/developer" },
  Media: { q: "video" },
  Passwords: { q: "password manager" },
  Privacy: { cat: "make_chrome_yours/privacy" },
  Userscripts: { q: "userscript manager" },
  Writing: { q: "writing assistant" },
  YouTube: { q: "youtube" },
  Productivity: { cat: "productivity/tools" },
  Workflow: { cat: "productivity/workflow" },
  Communication: { cat: "productivity/communication" },
  Education: { cat: "productivity/education" },
  Accessibility: { cat: "make_chrome_yours/accessibility" },
  Functionality: { cat: "make_chrome_yours/functionality" },
  Entertainment: { cat: "lifestyle/entertainment" },
  Games: { cat: "lifestyle/games" },
  Shopping: { cat: "lifestyle/shopping" },
  Social: { cat: "lifestyle/social" },
};

function api() {
  try {
    if (parent !== window && parent.tabs?.extensions?.available) return parent.tabs.extensions;
  } catch {}
  return null;
}

function installedIndex() {
  const ext = api();
  const map = new Map();
  if (ext) for (const e of ext.list()) { map.set(e.id, e); map.set(e.name.toLowerCase(), e); }
  return map;
}

function isInstalled(entry, idx) {
  return idx.has(entry.id) || idx.has(entry.name.toLowerCase());
}

/** A Web Store icon as its original PNG: the store's own URLs ask for a JPEG on white (a white square
 *  inside the rounded tile). Same as src/server/webstore.mjs storeIcon(). */
function storeIcon(url) {
  if (typeof url !== "string" || !/^https:\/\/lh\d\.googleusercontent\.com\//.test(url)) return url;
  return url.replace(/=[^/=]*$/, "") + "=s128";
}

/** The extension's logo, or its initial on an accent tile (like the page's own "S"). */
function setIcon(box, entry) {
  const letter = () => {
    const tile = document.createElement("span");
    tile.className = "letter";
    tile.textContent = ((entry.name || "").match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
    return tile;
  };
  // Built as nodes: the icon URL comes from the scraped store page.
  if (!entry.icon) return box.replaceChildren(letter());
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer"; // Google answers 429 when the page is http://localhost:9090
  img.onerror = () => img.replaceWith(letter());
  img.src = storeIcon(entry.icon);
  box.replaceChildren(img);
}

// --- live sync with the Chrome Web Store -----------------------------------
// Catalog entries get the real name/icon/description from the store (cached server-side at
// /v1/api/ext-meta/:id). Cards show catalog data first and upgrade in place as it arrives.
const metaCache = new Map(); // id -> metadata, or the request for it while it's in flight
async function fetchMeta(id) {
  if (metaCache.has(id)) return metaCache.get(id);
  const ssKey = `extmeta:${id}`;
  try {
    const cached = sessionStorage.getItem(ssKey);
    if (cached) { const d = JSON.parse(cached); metaCache.set(id, d); return d; }
  } catch {}
  const promise = fetch(`/v1/api/ext-meta/${id}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d) { try { sessionStorage.setItem(ssKey, JSON.stringify(d)); } catch {} }
      return d;
    })
    .catch(() => null);
  metaCache.set(id, promise);
  const data = await promise;
  metaCache.set(id, data);
  return data;
}

function applyMeta(entry, meta) {
  if (!meta) return;
  if (meta.name) entry.name = meta.name;
  if (meta.icon) entry.icon = meta.icon;
  if (meta.description) entry.description = meta.description;
}

// Fetches live data (cached by id) and applies it. One catalog object can back several cards,
// so each card updates itself; the flag only gates the network call.
async function enrich(entry) {
  if (!entry.id) return null;
  const meta = await fetchMeta(entry.id);
  applyMeta(entry, meta);
  entry._enriched = true;
  return meta;
}

const enrichObserver = new IntersectionObserver((entries, obs) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    obs.unobserve(e.target);
    const entry = e.target.__entry;
    if (entry) enrich(entry).then((m) => { if (m) updateCard(e.target, entry); });
  }
}, { rootMargin: "200px" });

function updateCard(node, entry) {
  const idx = installedIndex();
  setIcon(node.querySelector(".card-ico"), entry);
  node.querySelector(".card-name").textContent = entry.name;
  node.querySelector(".card-desc").textContent = entry.description || "";
  wireInstallButton(node.querySelector(".card-btn"), entry, idx);
}

async function load() {
  try {
    const data = await fetch("catalog.json").then((r) => r.json());
    catalog = (data.extensions || []).filter((e) => e && e.name && (e.id || e.path));
  } catch {
    catalog = [];
  }
  renderCategories();
  render();
}

function renderCategories() {
  const curated = [...new Set(catalog.map((e) => e.category || "Other"))];
  const cats = ["All", ...curated, ...Object.keys(LIVE).filter((c) => !curated.includes(c))];
  const nav = $("categories");
  nav.innerHTML = "";
  for (const c of cats) {
    const b = document.createElement("button");
    b.className = "cat" + (c === activeCategory ? " active" : "");
    b.textContent = c;
    b.onclick = () => { activeCategory = c; renderCategories(); render(); };
    nav.appendChild(b);
  }
}

function matches(entry) {
  if (activeCategory !== "All" && (entry.category || "Other") !== activeCategory) return false;
  if (!query) return true;
  const hay = `${entry.name} ${entry.author || ""} ${entry.description || ""} ${entry.category || ""}`.toLowerCase();
  return hay.includes(query);
}

function render() {
  const ext = api();
  $("unavailable").hidden = !!ext;

  const idx = installedIndex();
  const featured = catalog.filter((e) => e.featured && matches(e));
  $("featured-section").hidden = !(featured.length && !query && activeCategory === "All");
  $("featured").innerHTML = "";
  featured.forEach((e) => $("featured").appendChild(card(e, idx)));

  // Featured extensions aren't listed a second time while the Featured row shows.
  const showingFeatured = !$("featured-section").hidden;
  const list = catalog.filter((e) => matches(e) && !(showingFeatured && e.featured));
  $("grid-title").textContent =
    activeCategory === "All" ? (query ? "Results" : showingFeatured ? "More extensions" : "All extensions") : activeCategory;
  $("count").textContent = `${list.length} extension${list.length === 1 ? "" : "s"}`;
  const grid = $("grid");
  grid.innerHTML = "";
  list.forEach((e) => grid.appendChild(card(e, idx)));
  const liveSource = liveSourceNow();
  // A store-only category has no curated picks: just the live listing below.
  $("grid").closest("main").hidden = !list.length && !!liveSource;
  $("empty").hidden = list.length > 0 || !!liveSource;
  renderLive(idx, liveSource);
}

// --- live listings from the Chrome Web Store ---------------------------------
// The search, or the category's source, a page at a time from /v1/api/ext-search; the next page
// loads when the end of the list scrolls into view.
const live = { key: "", items: [], next: null, loading: false, done: false, error: "" };

/** "2M users · 4.3★" for a live result (the store's listings carry no developer name). */
function statsLine(item) {
  const users = item.users ? `${new Intl.NumberFormat("en", { notation: "compact" }).format(item.users)}${item.users >= 1000 ? "+" : ""} users` : "";
  const rating = item.ratings ? `${item.rating}★` : "";
  return [users, rating].filter(Boolean).join(" · ");
}

function liveSourceNow() {
  if (query) return { q: query };
  return activeCategory === "All" ? null : LIVE[activeCategory] ?? null;
}

function renderLive(idx, source) {
  const key = source ? JSON.stringify(source) : "";
  if (key !== live.key) {
    Object.assign(live, { key, items: [], next: null, loading: false, done: false, error: "" });
    if (source) loadLive();
  }
  $("live-section").hidden = !source;
  if (!source) return;
  // Curated picks already show above: not twice.
  const shown = new Set(catalog.filter(matches).map((e) => e.id));
  const items = live.items.filter((e) => !shown.has(e.id));
  const grid = $("live-grid");
  grid.replaceChildren(...items.map((e) => card(e, idx)));
  $("live-count").textContent = items.length ? `${items.length}${live.done ? "" : "+"}` : "";
  $("live-status").textContent = live.error || (live.loading ? "Loading…" : live.done && !items.length ? "Nothing found in the Web Store." : "");
}

async function loadLive() {
  if (live.loading || live.done || !live.key) return;
  const key = live.key;
  const source = JSON.parse(key);
  live.loading = true;
  live.error = "";
  renderLive(installedIndex(), source);
  try {
    const params = new URLSearchParams(source);
    if (live.next) params.set("token", live.next);
    const res = await fetch(`/v1/api/ext-search?${params}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Couldn't load the Web Store");
    const page = await res.json();
    if (key !== live.key) return; // the search changed meanwhile
    const have = new Set(live.items.map((e) => e.id));
    const label = query ? "Web Store" : activeCategory;
    for (const item of page.items ?? []) {
      if (have.has(item.id)) continue; // pages can repeat an item
      have.add(item.id);
      live.items.push({ ...item, author: statsLine(item), category: label, _enriched: true });
    }
    live.next = page.next ?? null;
    live.done = !live.next || !(page.items ?? []).length;
  } catch (e) {
    if (key === live.key) live.error = e?.message || "Couldn't load the Web Store";
  } finally {
    if (key === live.key) {
      live.loading = false;
      renderLive(installedIndex(), source);
      // Still on screen after this page (a tall window): the next one too.
      requestAnimationFrame(() => {
        const r = $("live-more").getBoundingClientRect();
        if (!live.error && r.top < innerHeight + 400) loadLive();
      });
    }
  }
}

new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) loadLive();
}, { rootMargin: "400px" }).observe($("live-more"));

function card(entry, idx) {
  const node = $("card-tpl").content.firstElementChild.cloneNode(true);
  setIcon(node.querySelector(".card-ico"), entry);
  node.querySelector(".card-name").textContent = entry.name;
  node.querySelector(".card-author").textContent = entry.author || "";
  node.querySelector(".card-desc").textContent = entry.description || "";
  node.querySelector(".card-cat").textContent = entry.category || "Other";

  const btn = node.querySelector(".card-btn");
  wireInstallButton(btn, entry, idx);

  const open = (e) => { if (!e.target.closest(".card-btn")) openModal(entry); };
  node.addEventListener("click", open);
  node.addEventListener("keydown", (e) => { if (e.key === "Enter") openModal(entry); });

  node.__entry = entry;
  if (entry.id) {
    if (entry._enriched) updateCard(node, entry); // data already fetched for a sibling card
    else enrichObserver.observe(node);
  }
  return node;
}

function wireInstallButton(btn, entry, idx) {
  const installed = isInstalled(entry, idx);
  // Installed: a quiet "Installed" that turns into "Remove" on hover.
  btn.textContent = installed ? "Installed" : "Add";
  btn.classList.toggle("primary", !installed);
  btn.classList.toggle("installed", installed);
  btn.onmouseenter = () => { if (installed && !btn.disabled) btn.textContent = "Remove"; };
  btn.onmouseleave = () => { if (installed && !btn.disabled) btn.textContent = "Installed"; };
  btn.onclick = async (e) => {
    e.stopPropagation();
    const ext = api();
    if (!ext) return;
    btn.disabled = true;
    try {
      if (installed) {
        btn.textContent = "Removing…";
        const found = idx.get(entry.id) || idx.get(entry.name.toLowerCase());
        if (found) await ext.remove(found.id);
      } else {
        btn.textContent = "Adding…";
        await installEntry(ext, entry);
      }
    } catch (err) {
      // Shown in the details window: alert() would freeze every tab.
      console.error("[store]", err);
      openModal(entry);
      $("modal-status").textContent = err?.message || "Install failed.";
    } finally {
      btn.disabled = false;
      render();
    }
  };
}

async function installEntry(ext, entry) {
  if (entry.path) {
    const res = await fetch(entry.path);
    if (!res.ok) throw new Error(`Couldn't fetch package (${res.status}).`);
    return ext.install(await res.arrayBuffer(), entry.path.split("/").pop());
  }
  return ext.installFromStore(entry.id);
}

// ---- modal ----------------------------------------------------------------

function fillModal(entry) {
  setIcon($("modal-ico"), entry);
  $("modal-name").textContent = entry.name;
  $("modal-meta").textContent = [entry.author, entry.category].filter(Boolean).join(" · ");
  $("modal-desc").textContent = entry.longDescription || entry.description || "";
}

function openModal(entry) {
  const idx = installedIndex();
  fillModal(entry);
  // Pull live store data (cached) and refresh the modal in place.
  if (entry.id) enrich(entry).then((m) => { if (m && !$("modal").hidden) fillModal(entry); });
  $("modal-perms").textContent = entry.id
    ? `Chrome Web Store ID: ${entry.id}`
    : "Self-hosted package";
  $("modal-status").textContent = "";

  const btn = $("modal-install");
  const refresh = () => {
    const i2 = installedIndex();
    const installed = isInstalled(entry, i2);
    btn.textContent = installed ? "Remove" : "Add to Shadow";
    btn.classList.toggle("primary", !installed);
    btn.classList.toggle("danger", installed);
    btn.onclick = async () => {
      const ext = api();
      if (!ext) return;
      btn.disabled = true;
      $("modal-status").textContent = installed ? "Removing…" : "Installing…";
      try {
        if (installed) {
          const found = i2.get(entry.id) || i2.get(entry.name.toLowerCase());
          if (found) await ext.remove(found.id);
          $("modal-status").textContent = "Removed.";
        } else {
          await installEntry(ext, entry);
          $("modal-status").textContent = "Installed — reload open tabs for it to take effect.";
        }
      } catch (err) {
        $("modal-status").textContent = err?.message || "Failed.";
      } finally {
        btn.disabled = false;
        refresh();
        render();
      }
    };
  };
  refresh();
  $("modal").hidden = false;
}

$("modal-close").onclick = () => ($("modal").hidden = true);
$("modal").onclick = (e) => { if (e.target === $("modal")) $("modal").hidden = true; };
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("modal").hidden = true; });

// ---- add by URL / ID ------------------------------------------------------

$("add-url").onclick = () => {
  const box = $("url-box");
  box.hidden = !box.hidden;
  $("add-url").classList.toggle("active", !box.hidden);
  if (!box.hidden) $("url-input").focus();
};
$("url-cancel").onclick = () => {
  $("url-box").hidden = true;
  $("add-url").classList.remove("active");
};
$("url-install").onclick = installFromUrl;
$("url-input").addEventListener("keydown", (e) => { if (e.key === "Enter") installFromUrl(); });

async function installFromUrl() {
  const ext = api();
  const input = $("url-input");
  if (!ext || !input.value.trim()) return;
  $("url-status").textContent = "Downloading from the Chrome Web Store…";
  try {
    await ext.installFromStore(input.value);
    $("url-status").textContent = "Installed — reload open tabs for it to take effect.";
    input.value = "";
    render();
  } catch (err) {
    $("url-status").textContent = err?.message || "Install failed.";
  }
}

// ---- search + live updates ------------------------------------------------

let searchTimer;
$("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    query = e.target.value.trim().toLowerCase();
    render();
  }, 120);
});

const ext = api();
const unsub = ext?.onChange(() => render());
window.addEventListener("pagehide", () => unsub?.());

load();
try { parent.updateOmni(); parent.setTab(); } catch {}
