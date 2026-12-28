// New tab page: the search box and the speed dial (customizable shortcuts).
// Shortcuts are [{name, url, icon?}] under the "shortcuts" setting.
const maxShortcuts = 24;
const shortcutsContainer = document.querySelector(".shortcuts");
const addShortcutButton = document.querySelector(".shortcut.add");
const contextMenu = document.getElementById("shortcut-context-menu");
const $ = (id) => document.getElementById(id);

// Shadow's own destinations: a row of pills under the search box, apart from the speed dial.
const builtinShortcuts = [
  { name: "Games", url: "shadow://books", icon: "/assets/imgs/icons/shortcuts/games.svg" },
  { name: "AI", url: "shadow://ai", icon: "/assets/imgs/icons/shortcuts/ai.svg" },
  { name: "Settings", url: "shadow://settings", icon: "/assets/imgs/icons/shortcuts/settings.svg" },
  { name: "My Account", url: "shadow://account", icon: "/assets/imgs/icons/shortcuts/account.svg" },
  { name: "Desktops", url: "shadow://desktops", icon: "/assets/imgs/icons/shortcuts/desktops.svg", needs: "desktops" },
  { name: "Premium", url: "shadow://premium", icon: "/assets/imgs/icons/shortcuts/premium.svg", needs: "premium" },
  { name: "Roblox", url: "shadow://roblox", icon: "/v1/api/favicon?host=roblox.com&sz=64", soon: true },
];
// What this mirror's account service offers: a shortcut that `needs` something shows only then.
let offers = {};
const builtinUrls = new Set(builtinShortcuts.map((s) => s.url));
// Out of the box: these sites and the Add button.
const defaultShortcuts = [
  { name: "Google", url: "https://www.google.com" },
  { name: "TikTok", url: "https://www.tiktok.com" },
  { name: "Discord", url: "https://discord.com/app" },
  { name: "Spotify", url: "https://open.spotify.com" },
  { name: "Invidious", url: "https://invidious.tiekoetter.com" },
  { name: "Cinejoy", url: "https://cinejoy.pk/" },
];
// Defaults added after launch: each goes onto existing speed dials once ("shortcuts-added" lists them).
const addedDefaults = ["https://cinejoy.pk/"];
// The previous default speed dial: anyone who still has exactly it gets the shorter one.
const previousDefaults = ["https://www.google.com", "https://www.tiktok.com", "https://discord.com/app", "https://open.spotify.com", "https://animetsu.site", "https://www.instagram.com", "https://invidious.tiekoetter.com"];
// The previous defaults stopped working; anyone who still has exactly those gets the new set.
const retiredDefaults = new Set([
  "https://astra.pxi-fusion.com/embed/shadow/roblox",
  "https://astra.pxi-fusion.com/embed/shadow/clash-royale",
  "https://astra.pxi-fusion.com/embed/shadow/fortnite",
  "https://astra.pxi-fusion.com/embed/shadow/brawl-stars",
  "shadow://books",
]);

let shortcuts = [];
let selectedIndex = -1;
let dragIndex = -1;

function iconFor(shortcut) {
  if (shortcut.icon) return shortcut.icon;
  let host = shortcut.url;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(shortcut.url) ? shortcut.url : `https://${shortcut.url}`).hostname;
  } catch {}
  return `/v1/api/favicon?host=${encodeURIComponent(host)}&sz=64`;
}

const save = () => settings.set("shortcuts", shortcuts);

// Shadow runs its own Invidious at /in/. The Invidious shortcut goes there whenever it can actually
// play videos (YouTube sometimes rate-limits the server), and to the public instance otherwise.
const PUBLIC_INVIDIOUS = /^https?:\/\/invidious\.tiekoetter\.com/i;
let invidiousOk = null;
const invidiousHealthy = () =>
  (invidiousOk ??= fetch("/v1/api/invidious/health", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : { ok: false }))
    .then((d) => d.ok === true)
    .catch(() => false));
invidiousHealthy();

async function open(url, event) {
  if (PUBLIC_INVIDIOUS.test(url) && (await invidiousHealthy())) url = "/in" + (url.replace(PUBLIC_INVIDIOUS, "") || "/");
  try {
    if (event?.shiftKey || event?.ctrlKey || event?.metaKey) parent.createTab(url);
    else parent.load(url);
  } catch {
    location.href = `/?url=${encodeURIComponent(url)}`;
  }
}

function render() {
  shortcutsContainer.querySelectorAll(".shortcut:not(.add)").forEach((el) => el.remove());
  shortcuts.slice(0, maxShortcuts).forEach((shortcut, index) => {
    const el = document.createElement("a");
    el.className = "shortcut";
    el.draggable = true;
    el.title = shortcut.url;
    el.dataset.url = shortcut.url;
    el.dataset.index = String(index);
    const img = document.createElement("img");
    img.src = iconFor(shortcut);
    img.alt = "";
    img.draggable = false;
    img.addEventListener("error", () => (img.src = "assets/imgs/icons/logo.png"), { once: true });
    const label = document.createElement("p");
    label.textContent = shortcut.name;
    el.append(img, label);

    el.addEventListener("click", (e) => {
      e.preventDefault();
      open(shortcut.url, e);
    });
    // Hovering is a good hint the site is about to be opened: warm the connection.
    el.addEventListener("mouseenter", () => {
      try {
        parent.tabs?.prewarm?.(shortcut.url);
      } catch {}
    });
    el.addEventListener("dragstart", (e) => {
      dragIndex = index;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", shortcut.url);
      el.style.opacity = "0.5";
    });
    el.addEventListener("dragend", () => {
      dragIndex = -1;
      el.style.opacity = "";
    });
    el.addEventListener("dragover", (e) => {
      if (dragIndex !== -1) e.preventDefault();
    });
    el.addEventListener("drop", (e) => {
      if (dragIndex === -1 || dragIndex === index) return;
      e.preventDefault();
      const [moved] = shortcuts.splice(dragIndex, 1);
      shortcuts.splice(index, 0, moved);
      dragIndex = -1;
      save();
      render();
    });
    shortcutsContainer.insertBefore(el, addShortcutButton);
  });
  addShortcutButton.style.display = shortcuts.length >= maxShortcuts ? "none" : "";
}

function renderQuickLinks() {
  const row = document.querySelector(".quick-links");
  if (!row) return;
  row.replaceChildren(
    ...builtinShortcuts.filter((s) => !s.needs || offers[s.needs]).map((shortcut) => {
      const el = document.createElement("a");
      el.className = "quick-link";
      el.href = "#";
      el.title = shortcut.soon ? `${shortcut.name} (coming soon)` : shortcut.name;
      const img = document.createElement("img");
      img.src = shortcut.icon;
      img.alt = "";
      const label = document.createElement("span");
      label.textContent = shortcut.name;
      el.append(img, label);
      if (shortcut.soon) {
        const soon = document.createElement("span");
        soon.className = "quick-soon";
        soon.textContent = "Soon";
        el.append(soon);
      }
      el.addEventListener("click", (e) => {
        e.preventDefault();
        open(shortcut.url, e);
      });
      el.addEventListener("pointerenter", () => {
        try {
          parent.tabs?.prewarm?.(shortcut.url);
        } catch {}
      }, { once: true });
      return el;
    }),
  );
}

async function loadShortcuts() {
  renderQuickLinks();
  fetch("/v1/api/account/enabled", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : {}))
    .then((c) => {
      offers = { ...offers, ...c };
      if (c.desktops) renderQuickLinks();
    })
    .catch(() => {});
  // Gone once they have it.
  import("/assets/js/premium.js")
    .then((m) => m.getPremium())
    .then((p) => {
      offers = { ...offers, premium: p.perks?.length && !p.owned };
      if (offers.premium) renderQuickLinks();
    })
    .catch(() => {});
  const stored = await settings.get("shortcuts");
  const valid = Array.isArray(stored) ? stored.filter((s) => s && s.url) : [];
  if (valid.length && !valid.every((s) => retiredDefaults.has(s.url))) {
    shortcuts = valid;
    // Once per profile: Shadow's own shortcuts moved to the pills, so they leave the speed dial, and
    // an untouched old default speed dial becomes the new one-row set.
    if (!(await settings.get("shortcuts-builtins-v2"))) {
      shortcuts = shortcuts.filter((s) => !builtinUrls.has(s.url));
      if (shortcuts.length === previousDefaults.length && shortcuts.every((s, i) => s.url === previousDefaults[i]))
        shortcuts = defaultShortcuts.map((s) => ({ ...s }));
      await save();
      await settings.set("shortcuts-builtins-v2", true);
    }
  } else {
    shortcuts = defaultShortcuts.map((s) => ({ ...s }));
    await save();
    await settings.set("shortcuts-builtins-v2", true);
  }
  const added = (await settings.get("shortcuts-added")) ?? [];
  const fresh = addedDefaults.filter((url) => !added.includes(url));
  if (fresh.length) {
    for (const url of fresh) {
      const host = new URL(url).hostname;
      if (shortcuts.length < maxShortcuts && !shortcuts.some((s) => String(s.url).includes(host)))
        shortcuts.push({ ...defaultShortcuts.find((s) => s.url === url) });
    }
    await save();
    await settings.set("shortcuts-added", [...added, ...fresh]);
  }
  render();
}

// ---- add / edit: the shell's dialog (covers the whole window), or ui.js's own when this page isn't framed

async function shortcutDialog(title, confirm, shortcut = {}) {
  let ui = null;
  try {
    if (window.top !== window) ui = window.top.shadowUI;
  } catch {}
  if (!ui) {
    if (!document.querySelector('link[href="/css/features.css"]')) {
      document.head.insertAdjacentHTML("beforeend", '<link rel="stylesheet" href="/css/features.css" />');
    }
    ui = await import("/assets/js/ui.js");
  }
  const result = await ui.dialog({
    title,
    confirm,
    fields: [
      { name: "name", label: "Name", value: shortcut.name ?? "", placeholder: "Google" },
      { name: "url", label: "URL", value: shortcut.url ?? "", placeholder: "google.com" },
      { name: "icon", label: "Icon URL (optional)", value: shortcut.icon ?? "", placeholder: "Leave empty to use the site's icon" },
    ],
  });
  const url = result?.url.trim();
  if (!url) return null;
  const icon = result.icon.trim();
  return { name: result.name.trim() || url, url, ...(icon ? { icon } : {}) };
}

addShortcutButton.addEventListener("click", async (e) => {
  e.preventDefault();
  const shortcut = await shortcutDialog("Add shortcut", "Add");
  if (!shortcut || shortcuts.length >= maxShortcuts) return;
  shortcuts.push(shortcut);
  save();
  render();
});

// ---- context menu: open / edit / delete

shortcutsContainer.addEventListener("contextmenu", (event) => {
  const shortcut = event.target.closest(".shortcut");
  if (!shortcut || shortcut === addShortcutButton) return;
  event.preventDefault();
  selectedIndex = Number(shortcut.dataset.index);
  contextMenu.style.left = `${event.pageX}px`;
  contextMenu.style.top = `${event.pageY}px`;
  contextMenu.style.display = "block";
});
document.addEventListener("click", () => (contextMenu.style.display = "none"));

$("newtab-context-menu-option")?.addEventListener("click", () => {
  const shortcut = shortcuts[selectedIndex];
  if (!shortcut) return;
  try {
    parent.createTab(shortcut.url);
  } catch {}
});

$("edit-context-menu-option").addEventListener("click", async () => {
  const index = selectedIndex;
  const current = shortcuts[index];
  if (!current) return;
  const shortcut = await shortcutDialog("Edit shortcut", "Save", current);
  // The list may have changed while the dialog was open (another tab, sync).
  if (!shortcut || shortcuts[index] !== current) return;
  shortcuts[index] = shortcut;
  save();
  render();
});

$("delete-context-menu-option").addEventListener("click", () => {
  if (!shortcuts[selectedIndex]) return;
  shortcuts.splice(selectedIndex, 1);
  save();
  render();
});

// ---- search box

const address = $("uv-address");
$("uv-form").addEventListener("submit", (e) => {
  e.preventDefault();
  open(address.value);
});
// Typing here means a site is about to load: let the shell start the proxy now.
address.addEventListener(
  "focus",
  () => {
    try {
      parent.tabs?.ensureProxy?.().catch(() => {});
    } catch {}
  },
  { once: true },
);

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", loadShortcuts);
else loadShortcuts();
