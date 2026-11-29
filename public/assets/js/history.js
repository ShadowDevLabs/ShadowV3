// shadow://history: search (with highlighted matches), days, optional folding by site, and bulk
// actions on checked visits. Entries are {url, time, title, icon}, newest first.
//
// Class names are set with `.className =` / classList and ids looked up with getElementById, so
// the UI obfuscation (src/server/obfuscation.mjs) renames them.
import { HistoryHelper } from "/assets/js/history_helper.js";
import { SettingsManager } from "/assets/js/settings_manager.js";
import { dialog as localDialog, toast as localToast } from "/assets/js/ui.js";

const helper = new HistoryHelper();
const settings = new SettingsManager();
window.history_helper = helper;
window.settings = settings;

const PAGE = 300;
const list = document.getElementById("historyEntries");
const status = document.getElementById("status");
const search = document.getElementById("searchBar");
const groupToggle = document.getElementById("groupBySite");
const showMore = document.getElementById("showMore");
const clearButton = document.getElementById("deleteBtn");
const selectionBar = document.getElementById("selectionBar");
const selectionCount = document.getElementById("selectionCount");
const selectAll = document.getElementById("selectAll");
const empty = document.getElementById("empty");
const emptyTitle = document.getElementById("emptyTitle");
const emptyText = document.getElementById("emptyText");

const CHECK_PATH = "M3.2 8.4l3.1 3.1 6.5-6.7";
const REMOVE_ICON = "m256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z";
const CHEVRON = "M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z";

let entries = [];
let limit = PAGE;
let historyOn = true;
const selected = new Set(); // keys of checked visits
let shownKeys = []; // every visible visit, in order, for shift-click ranges
let lastClicked = null; // key of the last checkbox clicked

const keyOf = (entry) => `${entry.time} ${entry.url}`;

// The shell's dialogs and toasts cover the whole window; on their own, this page's.
const shell = (() => {
  try {
    return window.top !== window ? window.top.shadowUI : null;
  } catch {
    return null;
  }
})();
const dialog = (options) => (shell ?? { dialog: localDialog }).dialog(options);
const toast = (text, options) => (shell ?? { toast: localToast }).toast(text, options);

// ---------------------------------------------------------------- helpers

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function dayLabel(time) {
  const date = new Date(time);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const long = date.toLocaleDateString("default", { weekday: "long", month: "long", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  if (date.toDateString() === today.toDateString()) return ["Today", long];
  if (date.toDateString() === yesterday.toDateString()) return ["Yesterday", long];
  return [long, ""];
}

const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

function svg(path, viewBox = "0 -960 960 960") {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("viewBox", viewBox);
  el.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", path);
  el.append(p);
  return el;
}

/** A custom checkbox: a real (hidden) input for keyboard and screen readers, a drawn box on top. */
function checkbox(label) {
  const wrap = document.createElement("label");
  wrap.className = "hp-check";
  wrap.title = label;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("aria-label", label);
  const box = document.createElement("span");
  box.className = "hp-box";
  box.setAttribute("aria-hidden", "true");
  box.append(svg(CHECK_PATH, "0 0 16 16"));
  wrap.append(input, box);
  // Clicking the box never opens the row's page.
  wrap.addEventListener("click", (e) => e.stopPropagation());
  return { wrap, input };
}

/** `text` with every query word wrapped in <mark>, built as nodes (titles come from pages). */
function highlighted(text, words) {
  const span = document.createElement("span");
  if (!words.length) {
    span.textContent = text;
    return span;
  }
  const lower = text.toLowerCase();
  const marks = [];
  for (const word of words) {
    for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + word.length)) marks.push([at, at + word.length]);
  }
  marks.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [start, end] of marks) {
    if (start < pos) continue;
    span.append(text.slice(pos, start));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(start, end);
    span.append(mark);
    pos = end;
  }
  span.append(text.slice(pos));
  return span;
}

const open = (url, e) => {
  try {
    if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1)) parent.tabs.createTab(url, undefined, { active: !(e.ctrlKey || e.metaKey || e.button === 1) });
    else parent.tabs.load(url);
  } catch {
    location.href = url;
  }
};

// ---------------------------------------------------------------- rows

const boxes = new Map(); // visit key -> its checkbox input
const groupBoxes = []; // [{input, keys}] for day headings and site groups

function visitRow(entry, words) {
  const key = keyOf(entry);
  const row = document.createElement("div");
  row.className = "hp-row";
  row.dataset.key = key;
  row.title = entry.url;
  row.tabIndex = 0;
  row.setAttribute("role", "link");

  const { wrap, input } = checkbox("Select");
  input.checked = selected.has(key);
  input.addEventListener("click", (e) => toggleVisit(key, input.checked, e.shiftKey));
  boxes.set(key, input);

  const icon = document.createElement("img");
  icon.className = "hp-favicon";
  icon.alt = "";
  icon.loading = "lazy";
  icon.decoding = "async";
  icon.src = entry.icon || "/assets/imgs/icons/logo.png";
  icon.addEventListener("error", () => icon.classList.add("hp-favicon-missing"), { once: true });

  const text = document.createElement("div");
  text.className = "hp-text";
  const title = highlighted(entry.title || entry.url, words);
  title.className = "hp-title";
  const host = highlighted(hostOf(entry.url), words);
  host.className = "hp-host";
  text.append(title, host);

  const time = document.createElement("time");
  time.className = "hp-time";
  time.dateTime = new Date(entry.time).toISOString();
  time.textContent = timeFormat.format(entry.time);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "hp-remove";
  remove.title = "Remove from history";
  remove.setAttribute("aria-label", "Remove from history");
  remove.append(svg(REMOVE_ICON));
  remove.addEventListener("click", (e) => {
    e.stopPropagation();
    deleteVisits(new Set([key]));
  });

  row.append(wrap, icon, text, time, remove);
  row.classList.toggle("hp-selected", input.checked);
  row.addEventListener("click", (e) => open(entry.url, e));
  row.addEventListener("auxclick", (e) => e.button === 1 && open(entry.url, e));
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter") open(entry.url, e);
    else if (e.key === " ") {
      e.preventDefault();
      input.click();
    }
  });
  shownKeys.push(key);
  return row;
}

/** A group's checkbox (a day, or a site within a day): checks or clears all of `keys`. */
function groupCheckbox(label, keys) {
  const { wrap, input } = checkbox(label);
  input.addEventListener("click", () => {
    const on = input.checked;
    for (const key of keys) on ? selected.add(key) : selected.delete(key);
    lastClicked = null;
    syncSelection();
  });
  groupBoxes.push({ input, keys });
  return wrap;
}

function siteGroup(host, visits, words, openNow) {
  const group = document.createElement("details");
  group.className = "hp-site";
  group.open = openNow;
  const summary = document.createElement("summary");
  summary.className = "hp-row hp-site-row";
  const keys = visits.map(keyOf);

  const icon = document.createElement("img");
  icon.className = "hp-favicon";
  icon.alt = "";
  icon.src = visits[0].icon || "/assets/imgs/icons/logo.png";
  icon.addEventListener("error", () => icon.classList.add("hp-favicon-missing"), { once: true });
  const text = document.createElement("div");
  text.className = "hp-text";
  const title = highlighted(host, words);
  title.className = "hp-title";
  const count = document.createElement("span");
  count.className = "hp-host";
  count.textContent = `${visits.length} pages`;
  text.append(title, count);
  const time = document.createElement("time");
  time.className = "hp-time";
  time.textContent = timeFormat.format(visits[0].time);
  const chevron = svg(CHEVRON);
  chevron.classList.add("hp-chevron");

  summary.append(groupCheckbox(`Select every visit to ${host}`, keys), icon, text, time, chevron);
  const inner = document.createElement("div");
  inner.className = "hp-site-visits";
  inner.append(...visits.map((visit) => visitRow(visit, words)));
  group.append(summary, inner);
  return group;
}

// ---------------------------------------------------------------- render

function matching() {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length
    ? entries.filter((entry) => {
        const hay = `${entry.title ?? ""} ${entry.url}`.toLowerCase();
        return words.every((word) => hay.includes(word));
      })
    : entries;
  return { words, matches };
}

function render() {
  const { words, matches } = matching();
  const shown = matches.slice(0, limit);
  boxes.clear();
  groupBoxes.length = 0;
  shownKeys = [];
  list.textContent = "";

  // Entries are newest first, so days come out in order.
  const days = new Map();
  for (const entry of shown) {
    const key = new Date(entry.time).toDateString();
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(entry);
  }

  const fragment = document.createDocumentFragment();
  for (const items of days.values()) {
    const section = document.createElement("section");
    section.className = "hp-day";
    const heading = document.createElement("header");
    heading.className = "hp-day-head";
    const [label, sub] = dayLabel(items[0].time);
    const h2 = document.createElement("h2");
    h2.textContent = label;
    if (sub) {
      const small = document.createElement("span");
      small.className = "hp-day-sub";
      small.textContent = sub;
      h2.append(small);
    }
    const count = document.createElement("span");
    count.className = "hp-day-count";
    count.textContent = `${items.length} ${items.length === 1 ? "page" : "pages"}`;
    heading.append(groupCheckbox(`Select ${label}`, items.map(keyOf)), h2, count);

    const box = document.createElement("div");
    box.className = "hp-list";
    if (groupToggle.checked) {
      const sites = new Map();
      for (const entry of items) {
        const host = hostOf(entry.url);
        if (!sites.has(host)) sites.set(host, []);
        sites.get(host).push(entry);
      }
      for (const [host, visits] of sites) box.append(visits.length === 1 ? visitRow(visits[0], words) : siteGroup(host, visits, words, words.length > 0));
    } else {
      for (const entry of items) box.append(visitRow(entry, words));
    }
    section.append(heading, box);
    fragment.append(section);
  }
  list.append(fragment);

  showMore.hidden = matches.length <= limit;
  const any = entries.length > 0;
  empty.hidden = matches.length > 0;
  if (!any) {
    emptyTitle.textContent = historyOn ? "No history yet" : "History is off";
    emptyText.textContent = historyOn ? "Pages you visit will show up here." : "Turn it on in Settings to start keeping it.";
  } else if (!matches.length) {
    emptyTitle.textContent = "No matches";
    emptyText.textContent = `Nothing in your history matches “${search.value.trim()}”.`;
  }
  status.textContent = !any ? "" : words.length ? `${matches.length.toLocaleString()} ${matches.length === 1 ? "result" : "results"}` : `${entries.length.toLocaleString()} ${entries.length === 1 ? "page" : "pages"}`;
  clearButton.disabled = !any;
  // Selections hidden by a search stay selected; the bar counts only what's on screen.
  syncSelection();
}

// ---------------------------------------------------------------- selection

function toggleVisit(key, on, range) {
  if (range && lastClicked && lastClicked !== key) {
    const a = shownKeys.indexOf(lastClicked);
    const b = shownKeys.indexOf(key);
    if (a !== -1 && b !== -1) for (const k of shownKeys.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? selected.add(k) : selected.delete(k);
  }
  on ? selected.add(key) : selected.delete(key);
  lastClicked = key;
  syncSelection();
}

/** Brings every checkbox, row highlight and the selection bar in line with `selected`. */
function syncSelection() {
  for (const key of selected) if (!entries.some((entry) => keyOf(entry) === key)) selected.delete(key);
  for (const [key, input] of boxes) {
    const on = selected.has(key);
    input.checked = on;
    input.closest(".hp-row")?.classList.toggle("hp-selected", on);
  }
  for (const { input, keys } of groupBoxes) {
    const n = keys.filter((key) => selected.has(key)).length;
    input.checked = n > 0 && n === keys.length;
    input.indeterminate = n > 0 && n < keys.length;
  }
  const visible = shownKeys.filter((key) => selected.has(key)).length;
  const count = selected.size;
  document.body.classList.toggle("hp-selecting", count > 0);
  if (count > 0) {
    if (selectionBar.hidden) {
      selectionBar.hidden = false;
      selectionBar.classList.remove("hp-leaving");
    }
    selectionCount.textContent = `${count.toLocaleString()} selected` + (visible < count ? ` (${visible} shown)` : "");
    selectAll.checked = visible > 0 && visible === shownKeys.length;
    selectAll.indeterminate = visible > 0 && visible < shownKeys.length;
  } else if (!selectionBar.hidden && !selectionBar.classList.contains("hp-leaving")) {
    selectionBar.classList.add("hp-leaving");
    setTimeout(() => {
      if (selected.size === 0) selectionBar.hidden = true;
      selectionBar.classList.remove("hp-leaving");
    }, 160);
  }
}

function clearSelection() {
  selected.clear();
  lastClicked = null;
  syncSelection();
}

selectAll.addEventListener("click", () => {
  for (const key of shownKeys) selectAll.checked ? selected.add(key) : selected.delete(key);
  syncSelection();
});
document.getElementById("clearSelection").addEventListener("click", clearSelection);
document.getElementById("deleteSelected").addEventListener("click", () => deleteVisits(new Set(selected)));
document.getElementById("openSelected").addEventListener("click", async () => {
  const urls = entries.filter((entry) => selected.has(keyOf(entry))).map((entry) => entry.url);
  if (urls.length > 15) {
    const ok = await dialog({ title: `Open ${urls.length} tabs?`, message: "That's a lot of tabs at once, and each one loads its page.", confirm: `Open ${urls.length} tabs` });
    if (!ok) return;
  }
  try {
    for (const url of urls.reverse()) parent.tabs.createTab(url, undefined, { active: false });
  } catch {}
  clearSelection();
});

// ---------------------------------------------------------------- deleting

/** Collapses the rows going away, then drops them; a toast offers Undo. */
async function deleteVisits(keys, { quiet = false } = {}) {
  if (!keys.size) return;
  const rows = [...list.querySelectorAll(".hp-row")].filter((row) => keys.has(row.dataset.key));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduced && rows.length && rows.length <= 200) {
    await Promise.all(
      rows.map((row) =>
        row.animate(
          [
            { opacity: 1, height: `${row.offsetHeight}px` },
            { opacity: 0, height: "0px", paddingTop: "0px", paddingBottom: "0px", marginTop: "0px", marginBottom: "0px" },
          ],
          { duration: 220, easing: "cubic-bezier(0.5, 0, 0.75, 0)", fill: "forwards" },
        ).finished.catch(() => {}),
      ),
    );
  }
  let removed = [];
  try {
    removed = await helper.removeVisits(keys);
  } catch (e) {
    console.error("[history] delete failed", e);
    toast("Couldn't delete those pages. Try again.", { timeout: 3000 });
    return render();
  }
  for (const key of keys) selected.delete(key);
  entries = entries.filter((entry) => !keys.has(keyOf(entry)));
  render();
  if (quiet || !removed.length) return;
  toast(removed.length === 1 ? "Removed from history." : `Removed ${removed.length.toLocaleString()} pages from history.`, {
    timeout: 6000,
    buttons: [{ label: "Undo", onclick: () => undoDelete(removed) }],
  });
}

async function undoDelete(visits) {
  try {
    entries = await helper.restoreVisits(visits);
  } catch (e) {
    console.error("[history] undo failed", e);
    return;
  }
  render();
}

const RANGES = [
  ["hour", "Last hour", 60 * 60 * 1000],
  ["day", "Last 24 hours", 24 * 60 * 60 * 1000],
  ["week", "Last 7 days", 7 * 24 * 60 * 60 * 1000],
  ["month", "Last 4 weeks", 28 * 24 * 60 * 60 * 1000],
  ["all", "All time", Infinity],
];

clearButton.addEventListener("click", async () => {
  const result = await dialog({
    title: "Clear browsing history?",
    message: "Pages you visited in this time range are removed from this browser. Bookmarks, open tabs and downloads stay.",
    fields: [{ name: "range", label: "Time range", value: "all", options: RANGES.map(([value, label]) => ({ value, label })) }],
    confirm: "Clear history",
    danger: true,
  });
  if (!result) return;
  const span = RANGES.find(([value]) => value === result.range)?.[2] ?? Infinity;
  const since = span === Infinity ? -Infinity : Date.now() - span;
  const keys = new Set(entries.filter((entry) => (entry.time ?? 0) >= since).map(keyOf));
  if (!keys.size) return toast("Nothing to clear in that time range.", { timeout: 2500 });
  // The whole list at once: no per-row animation, the page empties in one go.
  list.classList.add("hp-clearing");
  await new Promise((resolve) => setTimeout(resolve, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200));
  list.classList.remove("hp-clearing");
  let removed = [];
  try {
    removed = await helper.removeVisits(keys);
  } catch (e) {
    console.error("[history] clear failed", e);
    return toast("Couldn't clear history. Try again.", { timeout: 3000 });
  }
  entries = entries.filter((entry) => !keys.has(keyOf(entry)));
  clearSelection();
  render();
  toast(`Cleared ${removed.length.toLocaleString()} ${removed.length === 1 ? "page" : "pages"}.`, {
    timeout: 8000,
    buttons: [{ label: "Undo", onclick: () => undoDelete(removed) }],
  });
});

// ---------------------------------------------------------------- input

let timer;
search.addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    limit = PAGE;
    render();
  }, 120);
});
groupToggle.addEventListener("change", () => {
  settings.set("history-group-by-site", groupToggle.checked);
  render();
});
showMore.addEventListener("click", () => {
  limit += PAGE;
  render();
});

document.addEventListener("keydown", (e) => {
  const typing = e.target.matches?.("input:not([type=checkbox]), textarea, select");
  if (e.key === "/" && !typing) {
    e.preventDefault();
    search.focus();
    search.select();
  } else if (e.key === "Escape") {
    if (typing && search.value) {
      search.value = "";
      search.dispatchEvent(new Event("input"));
    } else if (selected.size) clearSelection();
    else if (typing) search.blur();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !typing) {
    e.preventDefault();
    for (const key of shownKeys) selected.add(key);
    syncSelection();
  } else if ((e.key === "Delete" || e.key === "Backspace") && !typing && selected.size) {
    e.preventDefault();
    deleteVisits(new Set(selected));
  }
});

(async () => {
  const [stored, enabled, grouped] = await Promise.all([helper.get(), settings.get("history"), settings.get("history-group-by-site")]);
  entries = Array.isArray(stored) ? stored.filter((entry) => entry && typeof entry.url === "string") : [];
  historyOn = !!enabled; // the shell records visits only when this is on
  groupToggle.checked = !!grouped;
  render();
  document.body.classList.add("hp-ready");
})();
