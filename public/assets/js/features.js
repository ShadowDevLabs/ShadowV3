// Command palette (Alt+K) and find-in-page (Alt+F) for the browser shell.
// tabs.js owns the Tab instance and wires the shortcuts; this module owns the UI.

// ----------------------------------------------------------------- fuzzy match
// Subsequence scorer: every char of `q` must appear in order. Contiguous runs and word starts score higher.
function fuzzy(q, text) {
  if (!q) return 0;
  q = q.toLowerCase();
  const t = text.toLowerCase();
  let qi = 0, score = 0, run = 0, prev = -1;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      run = prev === i - 1 ? run + 1 : 1;
      score += run * 3;
      if (i === 0 || /[\s/._-]/.test(t[i - 1])) score += 6; // word boundary
      prev = i;
      qi++;
    }
  }
  return qi === q.length ? score - text.length * 0.02 : -1;
}

// ----------------------------------------------------------------- palette
let paletteEl, paletteInput, paletteList, paletteItems = [], paletteActive = 0, paletteOpen = false;

function buildPalette() {
  paletteEl = document.createElement("div");
  paletteEl.id = "cmd-palette";
  paletteEl.innerHTML =
    '<div class="cmd-box"><input id="cmd-input" placeholder="Type a command, tab, or URL…" autocomplete="off" spellcheck="false">' +
    '<div class="cmd-scroll"><div id="cmd-list"></div>' +
    '<div class="cmd-edge cmd-edge-up" aria-hidden="true"><svg viewBox="0 -960 960 960"><path d="M480-528 296-344l-56-56 240-240 240 240-56 56-184-184Z"/></svg></div>' +
    '<div class="cmd-edge cmd-edge-down" aria-hidden="true"><svg viewBox="0 -960 960 960"><path d="M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z"/></svg></div></div></div>';
  document.body.appendChild(paletteEl);
  paletteInput = paletteEl.querySelector("#cmd-input");
  paletteList = paletteEl.querySelector("#cmd-list");
  edgeScroll(paletteEl.querySelector(".cmd-scroll"));
  paletteEl.addEventListener("mousedown", (e) => { if (e.target === paletteEl) closePalette(); });
  paletteInput.addEventListener("input", renderPalette);
  paletteInput.addEventListener("keydown", paletteKey);
}

// Only a visible arrow starts scrolling. Once active, its range extends past the list.
const EDGE_MIN = 90; // px/s on entry
const EDGE_MAX = 2400;
const EDGE_OVERRUN = 112; // px beyond the active strip
function edgeScroll(box) {
  const up = box.querySelector(".cmd-edge-up");
  const down = box.querySelector(".cmd-edge-down");
  let speed = 0, last = 0, frame = 0, active = null;
  let entryDepth = 0;
  const update = () => {
    const max = paletteList.scrollHeight - paletteList.clientHeight;
    up.classList.toggle("on", paletteList.scrollTop > 1);
    down.classList.toggle("on", paletteList.scrollTop < max - 1);
    if (active && !active.classList.contains("on")) stop();
  };
  const step = (now) => {
    if (!speed) return;
    const dt = last ? Math.min(now - last, 50) : 16;
    last = now;
    paletteList.scrollTop += speed * dt / 1000;
    update();
    if (speed) frame = requestAnimationFrame(step);
  };
  function stop() {
    speed = 0;
    active?.classList.remove("scrolling");
    active?.style.removeProperty("--edge-depth");
    active = null;
    cancelAnimationFrame(frame);
  }
  paletteEl.addEventListener("pointermove", (e) => {
    if (!paletteOpen || !e.isPrimary) return;
    const edge = e.target.closest(".cmd-edge.on") || active;
    if (!edge) return;
    const r = edge.getBoundingClientRect();
    const dir = edge === down ? 1 : -1;
    const depth = dir > 0 ? e.clientY - r.top : r.bottom - e.clientY;
    const limit = r.height + EDGE_OVERRUN;
    if (e.clientX < r.left || e.clientX >= r.right || depth < 0 || depth > limit) return stop();

    if (edge !== active) {
      stop();
      if (depth > r.height) return;
      active = edge;
      active.classList.add("scrolling");
      entryDepth = depth;
      last = 0;
      frame = requestAnimationFrame(step);
    }
    // Enter slowly from either side. Moving back toward the rows lowers the starting point.
    entryDepth = Math.min(entryDepth, depth);
    const progress = (depth - entryDepth) / (limit - entryDepth);
    speed = dir * (EDGE_MIN + (EDGE_MAX - EDGE_MIN) * progress ** 1.25);
    active.style.setProperty("--edge-depth", progress.toFixed(2));
  });
  paletteEl.addEventListener("pointerleave", stop);
  paletteEl.addEventListener("pointercancel", stop);
  paletteEl.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") stop(); });
  window.addEventListener("blur", stop);
  paletteList.stopEdgeScroll = stop;
  paletteList.addEventListener("scroll", update, { passive: true });
  paletteList.updateEdges = update;
}

function actionsFor(tabs) {
  const t = tabs.tabsArr[tabs.activeTabIndex];
  const a = [
    { label: "New tab", hint: "Alt+T", run: () => tabs.createTab() },
    { label: "Reopen closed tab", hint: "Alt+Shift+T", run: () => tabs.reopenClosedTab() },
    { label: "Close tab", hint: "Alt+W", run: () => tabs.closeTab() },
    { label: "Duplicate tab", hint: "Alt+D", run: () => tabs.duplicateTab() },
    { label: (t && t.pinned ? "Unpin tab" : "Pin tab"), hint: "Alt+P", run: () => tabs.setPinned(tabs.activeTabIndex, !t?.pinned) },
    { label: t?.muted ? "Unmute tab" : "Mute tab", hint: "Alt+M", run: () => tabs.toggleMute() },
    ...(t && !t.pinned && !t.groupId ? [{ label: "Add tab to new group", run: () => tabs.groups.createWith(t) }] : []),
    { label: "Reload", hint: "Alt+R", run: () => tabs.refresh() },
    { label: "Find in page", hint: "Alt+F", run: () => openFind(tabs) },
    { label: "Immersive mode", hint: "Alt+Enter", run: () => tabs.toggleImmersive() },
    { label: "Performance stats", hint: "Alt+I", run: () => tabs.perf.toggle() },
    { label: "Zoom in", hint: "Alt +", run: () => tabs.setZoom(tabs.activeTabIndex, "in") },
    { label: "Zoom out", hint: "Alt −", run: () => tabs.setZoom(tabs.activeTabIndex, "out") },
    { label: "Reset zoom", hint: "Alt 0", run: () => tabs.setZoom(tabs.activeTabIndex, "reset") },
    { label: "New private tab", hint: "Alt+Shift+N", run: () => tabs.createTab("shadow://new", undefined, { private: true }) },
    { label: tabs.split ? "Exit split view" : "Split view", hint: "Alt+S", run: () => tabs.toggleSplit() },
    { label: tabs.verticalTabs ? "Horizontal tabs" : "Vertical tabs", hint: "Alt+V", run: () => tabs.setVerticalTabs(!tabs.verticalTabs) },
    { label: "Reader mode", hint: "Alt+Shift+R", run: () => import("/assets/js/pagetools.js").then((m) => m.toggleReader(tabs)) },
    { label: "Take screenshot", hint: "Alt+Shift+S", run: () => import("/assets/js/pagetools.js").then((m) => m.screenshot(tabs)) },
    { label: "Picture in picture", run: () => import("/assets/js/pagetools.js").then((m) => m.togglePictureInPicture(tabs)) },
    { label: "Download this video", run: () => import("/assets/js/pagetools.js").then((m) => m.downloadVideo(tabs)) },
    { label: "Save page as…", run: () => import("/assets/js/pagetools.js").then((m) => m.savePage(tabs)) },
    { label: `Dark mode for every site: turn ${tabs.forceDark ? "off" : "on"}`, run: () => tabs.setForceDark(!tabs.forceDark) },
    { label: "Site settings", run: () => tabs.showSitePanel() },
    { label: "Downloads", hint: "Alt+J", run: () => tabs.createTab("shadow://downloads") },
    { label: "Save tabs as a workspace", run: () => tabs.workspaces.saveCurrent() },
    ...(tabs.groups?.paletteItems(tabs.tabsArr[tabs.activeTabIndex]) ?? []),
    { label: window.bookmarksManager?.visible ? "Hide bookmarks bar" : "Show bookmarks bar", hint: "Alt+B", run: () => window.bookmarksManager?.setVisible(!window.bookmarksManager.visible) },
    { label: "Open devtools", run: () => tabs.toggleDevTools() },
    { label: "Bookmark this page", run: () => window.bookmarksManager?.toggleCurrent() },
    { label: "Settings", run: () => tabs.createTab("shadow://settings") },
    { label: "Store", run: () => tabs.createTab("shadow://store") },
    { label: "Extensions", run: () => tabs.createTab("shadow://extensions") },
    { label: "Games", run: () => tabs.createTab("shadow://books") },
    { label: "History", run: () => tabs.createTab("shadow://history") },
    { label: "Home", run: () => tabs.createTab("shadow://home") },
  ];
  if (window.shadowPwa?.canInstall) a.push({ label: "Install Shadow as an app", run: () => window.shadowPwa.install() });
  // Saved workspaces: open one alongside the current tabs.
  for (const workspace of tabs.workspaces?.list ?? []) {
    a.push({ label: workspace.name, kind: "Workspace", run: () => tabs.workspaces.open(workspace.id) });
  }
  // Saved bookmarks, so the palette is also a bookmark launcher.
  for (const bookmark of window.bookmarksManager?.list ?? []) {
    a.push({ label: bookmark.title || bookmark.url, kind: "Bookmark", run: () => tabs.load(bookmark.url) });
  }
  // Tabs open on other devices (cloud sync).
  for (const remote of window.shadowSync?.remoteTabs() ?? []) {
    a.push({ label: remote.title || remote.url, kind: remote.device, run: () => tabs.createTab(remote.url) });
  }
  // Open tabs, so the palette doubles as a tab switcher.
  tabs.tabsArr.forEach((tab, i) => {
    if (i === tabs.activeTabIndex) return;
    a.push({ label: tabs.titleFor(tab), kind: "Tab", icon: tab.img.src, run: () => tabs.switchTab(i) });
  });
  return a;
}

function renderPalette() {
  paletteList.stopEdgeScroll();
  const tabs = window.tabs;
  const q = paletteInput.value.trim();
  let items = actionsFor(tabs).map((it) => ({ it, score: q ? fuzzy(q, it.label) : 0 }));
  if (q) items = items.filter((x) => x.score >= 0).sort((a, b) => b.score - a.score);
  paletteItems = items.map((x) => x.it);

  // A query that isn't a clear command becomes a quick open/search: at the top, unless a command
  // contains every word typed ("collapse group", "split view"), which Enter should run instead.
  if (q && (/\s|\.|:/.test(q) || paletteItems.length === 0)) {
    const words = q.toLowerCase().split(/\s+/);
    const isCommand = paletteItems.some((it) => it.kind !== "Tab" && it.kind !== "Bookmark" && words.every((w) => it.label.toLowerCase().includes(w)));
    const open = { label: `Open “${q}”`, kind: "Go", run: () => tabs.createTab(q) };
    if (isCommand) paletteItems.splice(Math.min(paletteItems.length, 5), 0, open);
    else paletteItems.unshift(open);
  }
  paletteItems = paletteItems.slice(0, 50);
  paletteActive = 0;

  // Rows are kept between keystrokes and only moved, added or dropped: typing used to rebuild ~50
  // rows (and their images) on every key.
  const counts = new Map();
  const rows = paletteItems.map((it, i) => {
    const base = `${it.kind ?? ""}\0${it.label}\0${it.hint ?? ""}\0${it.icon ?? ""}`;
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    const row = paletteRow(`${base}\0${n}`, it);
    row.index = i;
    row.classList.toggle("active", i === paletteActive);
    return row;
  });
  rows.forEach((row, i) => {
    const at = paletteList.children[i];
    if (at !== row) paletteList.insertBefore(row, at ?? null);
  });
  while (paletteList.children.length > rows.length) paletteList.lastElementChild.remove();
  paletteList.scrollTop = 0;
  requestAnimationFrame(() => paletteList.updateEdges?.());
}

let paletteRows = new Map(); // key -> row, for the palette's current opening

function paletteRow(key, it) {
  let row = paletteRows.get(key);
  if (row) return row;
  row = document.createElement("div");
  row.className = "cmd-item";
  // Built node by node: labels, kinds (device names from sync) and icon URLs
  // all come from pages or other devices.
  const add = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    row.appendChild(node);
    return node;
  };
  if (it.icon) {
    const img = add("img");
    img.alt = "";
    img.onerror = () => img.remove();
    img.src = it.icon;
  } else {
    add("span", "cmd-dot");
  }
  add("span", "cmd-label", it.label);
  if (it.kind) add("span", "cmd-kind", it.kind);
  if (it.hint) add("span", "cmd-hint", it.hint);
  row.addEventListener("mousedown", (e) => { e.preventDefault(); runPalette(row.index); });
  // Only real pointer movement highlights a row, and hovering never scrolls the list: the
  // mousemove Chrome fires when content scrolls under a still pointer used to run it away.
  row.addEventListener("pointermove", (e) => {
    if (e.movementX === 0 && e.movementY === 0) return;
    if (row.index !== paletteActive) setActive(row.index, { scroll: false });
  });
  paletteRows.set(key, row);
  return row;
}

function setActive(i, { scroll = true } = {}) {
  paletteList.children[paletteActive]?.classList.remove("active");
  paletteActive = i;
  paletteList.children[i]?.classList.add("active");
  // The list only: scrollIntoView() would scroll the shell behind the palette too.
  const row = paletteList.children[i];
  if (row && scroll) {
    if (row.offsetTop < paletteList.scrollTop) paletteList.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > paletteList.scrollTop + paletteList.clientHeight) paletteList.scrollTop = row.offsetTop + row.offsetHeight - paletteList.clientHeight;
  }
}

function paletteKey(e) {
  if (e.key === "Escape") { e.preventDefault(); return closePalette(); }
  if (e.key === "ArrowDown") { e.preventDefault(); setActive(Math.min(paletteActive + 1, paletteItems.length - 1)); }
  else if (e.key === "ArrowUp") { e.preventDefault(); setActive(Math.max(paletteActive - 1, 0)); }
  else if (e.key === "Enter") { e.preventDefault(); runPalette(paletteActive); }
}

function runPalette(i) {
  const it = paletteItems[i];
  closePalette();
  try { it?.run(); } catch (err) { console.error("[palette]", err); }
}

export function openCommandPalette(tabs) {
  window.tabs = tabs;
  if (!paletteEl) buildPalette();
  if (paletteOpen) return closePalette();
  paletteOpen = true;
  clearTimeout(closePalette.timer);
  paletteEl.classList.remove("closing");
  paletteEl.classList.add("open");
  paletteInput.value = "";
  paletteRows = new Map(); // labels (tab titles, bookmarks) may have changed since last time
  renderPalette();
  paletteInput.focus();
}

function closePalette() {
  paletteOpen = false;
  if (!paletteEl?.classList.contains("open")) return;
  paletteList.stopEdgeScroll();
  paletteEl.classList.add("closing");
  clearTimeout(closePalette.timer);
  closePalette.timer = setTimeout(() => paletteEl.classList.remove("open", "closing"), 130);
}

// ----------------------------------------------------------------- find in page
let findEl, findInput, findCount, findState = null;

function activeDoc(tabs) {
  const tab = tabs.tabsArr[tabs.activeTabIndex];
  try { return { doc: tab.iframe.contentDocument, win: tab.iframe.contentWindow }; } catch { return null; }
}

function buildFind() {
  findEl = document.createElement("div");
  findEl.id = "find-bar";
  findEl.innerHTML =
    '<input id="find-input" placeholder="Find in page" autocomplete="off" spellcheck="false">' +
    '<span id="find-count">0/0</span>' +
    '<button id="find-prev" title="Previous (Shift+Enter)">▲</button>' +
    '<button id="find-next" title="Next (Enter)">▼</button>' +
    '<button id="find-close" title="Close (Esc)">✕</button>';
  document.body.appendChild(findEl);
  findInput = findEl.querySelector("#find-input");
  findCount = findEl.querySelector("#find-count");
  // Searching rewrites the page's text nodes, so wait for a pause in typing.
  let findTimer;
  findInput.addEventListener("input", () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(() => search(findInput.value), 140);
  });
  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
  });
  findEl.querySelector("#find-next").addEventListener("click", () => step(1));
  findEl.querySelector("#find-prev").addEventListener("click", () => step(-1));
  findEl.querySelector("#find-close").addEventListener("click", closeFind);
}

function clearMarks() {
  if (!findState) return;
  // Put the text back, then merge the split text nodes once per parent (doing
  // it per mark made clearing a few thousand matches visibly slow).
  const parents = new Set();
  for (const m of findState.marks) {
    const parent = m.parentNode;
    if (!parent) continue;
    try {
      parent.replaceChild(m.ownerDocument.createTextNode(m.textContent), m);
      parents.add(parent);
    } catch {}
  }
  for (const parent of parents) {
    try {
      parent.normalize();
    } catch {}
  }
  findState.marks = [];
}

/** The port to the active page when it runs in a process of its own: it does the finding (stomp-guest.js). */
const guest = () => window.tabs.tabsArr[window.tabs.activeTabIndex]?.guest;
export function showFound(text) {
  if (findCount) findCount.textContent = text;
}

function search(query) {
  if (guest()) return guest().postMessage({ find: { text: query.trim(), back: false } });
  const ctx = activeDoc(window.tabs);
  if (!ctx || !ctx.doc || !ctx.doc.body) return;
  clearMarks();
  findState = { doc: ctx.doc, marks: [], current: -1 };
  query = query.trim();
  if (!query) { findCount.textContent = "0/0"; return; }

  const needle = query.toLowerCase();
  const walker = ctx.doc.createTreeWalker(ctx.doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentNode?.nodeName;
      if (p === "SCRIPT" || p === "STYLE" || p === "NOSCRIPT") return NodeFilter.FILTER_REJECT;
      return node.nodeValue.toLowerCase().includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const targets = [];
  let n;
  while ((n = walker.nextNode()) && targets.length < 2000) targets.push(n);

  for (const node of targets) {
    const text = node.nodeValue;
    const frag = ctx.doc.createDocumentFragment();
    let i = 0, idx;
    const lower = text.toLowerCase();
    while ((idx = lower.indexOf(needle, i)) !== -1) {
      if (idx > i) frag.appendChild(ctx.doc.createTextNode(text.slice(i, idx)));
      const mark = ctx.doc.createElement("mark");
      mark.className = "__shadow-find";
      mark.textContent = text.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      findState.marks.push(mark);
      i = idx + needle.length;
      if (findState.marks.length >= 2000) break;
    }
    if (i < text.length) frag.appendChild(ctx.doc.createTextNode(text.slice(i)));
    node.parentNode?.replaceChild(frag, node);
  }
  if (findState.marks.length) step(1);
  else findCount.textContent = "0/0";
}

function step(dir) {
  if (guest()) return guest().postMessage({ find: { text: findInput.value.trim(), back: dir < 0 } });
  if (!findState || !findState.marks.length) return;
  if (findState.current >= 0) findState.marks[findState.current]?.classList.remove("current");
  findState.current = (findState.current + dir + findState.marks.length) % findState.marks.length;
  const mark = findState.marks[findState.current];
  mark.classList.add("current");
  mark.scrollIntoView({ block: "center", behavior: "smooth" });
  findCount.textContent = `${findState.current + 1}/${findState.marks.length}`;
}

export function openFind(tabs) {
  window.tabs = tabs;
  if (!findEl) buildFind();
  findEl.classList.add("open");
  findInput.focus();
  findInput.select();
  if (findInput.value) search(findInput.value);
}

export function closeFind() {
  clearMarks();
  guest()?.postMessage({ find: { text: "", back: false } });
  findState = null;
  findEl?.classList.remove("open");
}

// Called by tabs.js when the active page navigates, so stale marks don't linger.
export function resetFind() {
  if (findState) { findState.marks = []; findState = null; }
  if (findEl?.classList.contains("open")) findEl.classList.remove("open");
}
