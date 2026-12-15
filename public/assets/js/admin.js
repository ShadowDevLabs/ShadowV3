// Shadow admin dashboard (admin.html, shadow://admin). Reads admin-only JSON routes:
//   /v1/api/admin/overview              what this mirror runs (index.js)
//   /v1/api/session/admin/*             bot gate stats, lookups, support codes (shadow-ops page pass)
//   /v1/api/dusq/admin?format=json      Dusq interest survey (dusq.mjs)
//   /v1/api/admin/cloud                 cloud game queue demand (astra.mjs / cloud-queue.mjs)
//   /v1/api/admin/metrics, /members     traffic, games and accounts (metrics.mjs, accounts)
// Every route checks the signed-in account itself; this page only draws what it gets.
// Class names are static literals (`class:`) so the obfuscation renamer can follow them; state goes in
// data- attributes.
import { h } from "/assets/js/ui.js";

const $ = (id) => document.getElementById(id);
const view = $("view");
const nav = $("nav");
const framed = window !== window.top;
let shell = null;
try {
  shell = framed ? window.parent.tabs ?? null : null;
} catch {}

// ------------------------------------------------------------------ helpers

async function getJson(url) {
  const r = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  if (r.status === 403 || r.status === 401) throw Object.assign(new Error("Administrator access required."), { denied: true });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
const fmt = new Intl.NumberFormat();
const num = (n) => (n == null ? "—" : fmt.format(n));
const ago = (t) => {
  const s = Math.round((Date.now() - Number(t)) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const when = (t) => new Date(Number(t)).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const parse = (json, fallback = null) => {
  try {
    return typeof json === "string" ? JSON.parse(json) : json ?? fallback;
  } catch {
    return fallback;
  }
};

function card(title, hint, ...body) {
  return h("section", { class: "admin-card" }, h("div", { class: "admin-card-head" }, h("h2", {}, title), hint ? h("span", { class: "admin-hint" }, hint) : null), ...body);
}
/** Two (or more) cards sharing a full row, so a pair doesn't leave the grid's third column empty. */
const pair = (...cards) => h("div", { class: "admin-pair" }, ...cards);
function wide(el) {
  el.dataset.wide = "";
  return el;
}
const today = () => new Date().toISOString().slice(0, 10);
/** Changes a kpi()'s number in place (live updates), with a brief flash when it moved. */
function setKpi(el, n) {
  const v = el.valueEl;
  const text = num(n);
  if (v.textContent === text) return;
  v.textContent = text;
  el.dataset.fresh = "";
  setTimeout(() => delete el.dataset.fresh, 1200);
}
function kpi(value, label, tone) {
  const v = h("span", { class: "admin-kpi-value" }, value);
  const el = h("div", { class: "admin-kpi", dataset: tone ? { tone } : {} }, v, h("span", { class: "admin-kpi-label" }, label));
  el.valueEl = v;
  return el;
}
function empty(text) {
  return h("p", { class: "admin-empty" }, text);
}
function pill(text, tone) {
  return h("span", { class: "admin-pill", dataset: tone ? { tone } : {} }, text);
}
/** rows: [label, value]; tone "bad" for red bars. */
function bars(rows, { tone, max } = {}) {
  if (!rows.length) return empty("Nothing in this range.");
  const top = max ?? Math.max(...rows.map(([, v]) => v), 1);
  return h(
    "div",
    { class: "admin-bars" },
    rows.map(([label, value, extra]) =>
      h(
        "div",
        { class: "admin-bar-row" },
        h("span", { class: "admin-bar-label", title: String(label) }, label),
        h("span", { class: "admin-bar-value" }, extra ?? num(value)),
        h("span", { class: "admin-bar-track" }, h("span", { class: "admin-bar-fill", dataset: tone ? { tone } : {}, style: { width: `${Math.max(1.5, (value / top) * 100)}%` } })),
      ),
    ),
  );
}
/** columns: [{ label, segs: { key: value } }]; keys draw in the order given. */
function chart(columns, keys, axis) {
  if (!columns.length) return empty("Nothing in this range.");
  const top = Math.max(...columns.map((c) => keys.reduce((s, k) => s + (c.segs[k] || 0), 0)), 1);
  return h(
    "div",
    {},
    h(
      "div",
      { class: "admin-chart" },
      columns.map((c) =>
        h(
          "div",
          { class: "admin-col", title: `${c.label}\n` + keys.map((k) => `${k}: ${c.segs[k] || 0}`).join("\n") },
          keys.map((k) => h("span", { class: "admin-seg", dataset: { k }, style: { height: `${((c.segs[k] || 0) / top) * 100}%` } })),
        ),
      ),
    ),
    h("div", { class: "admin-axis" }, h("span", {}, axis[0]), h("span", {}, axis[1])),
  );
}
// SVG, which h() can't make (it makes HTML elements).
const SVGNS = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids.flat().filter(Boolean));
  return el;
}
/**
 * An area chart of points [{ t, ...values }]: `key` filled, `line` (optional) as a thin second line.
 * Hovering shows the nearest point. Keeps its own size: 1000 x 220 user units, stretched to fit.
 */
function areaChart(points, key, { line, label = key, lineLabel = line, start, end } = {}) {
  if (!points.length) return empty("No samples yet. They start a minute after the server does.");
  const W = 1000, H = 220, top = 10, bottom = 6, left = 0;
  const t0 = start ?? points[0].t, t1 = Math.max(end ?? points.at(-1).t, t0 + 1);
  const max = Math.max(4, ...points.map((p) => Math.max(p[key] || 0, line ? p[line] || 0 : 0)));
  // Four even ticks on round numbers (1, 2, 2.5 or 5 times a power of ten).
  const nice = (() => {
    const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((v) => v >= raw);
    return Math.max(4, Math.round(step * 4));
  })();
  const x = (t) => left + ((t - t0) / (t1 - t0)) * (W - left - 4);
  const y = (v) => top + (1 - v / nice) * (H - top - bottom);
  const path = (k) => points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[k] || 0).toFixed(1)}`).join("");
  // The SVG stretches to the card, so text and the hover dot are HTML on top of it (they'd stretch too).
  const pct = (v, of) => `${((v / of) * 100).toFixed(2)}%`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(nice * f));
  const grid = ticks.map((v) => svg("line", { x1: left, x2: W, y1: y(v), y2: y(v), class: "admin-grid-line" }));
  const labels = ticks.map((v) => h("span", { class: "admin-axis-text", style: { top: pct(y(v), H) } }, num(v)));
  const area = `${path(key)}L${x(points.at(-1).t).toFixed(1)},${y(0)}L${x(points[0].t).toFixed(1)},${y(0)}Z`;
  const dot = h("span", { class: "admin-area-dot", hidden: true });
  const tip = h("div", { class: "admin-tip", hidden: true });
  const plot = svg(
    "svg",
    { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", class: "admin-area" },
    grid,
    svg("path", { d: area, class: "admin-area-fill" }),
    svg("path", { d: path(key), class: "admin-area-line", "vector-effect": "non-scaling-stroke" }),
    line ? svg("path", { d: path(line), class: "admin-area-line2", "vector-effect": "non-scaling-stroke" }) : null,
  );
  const wrap = h("div", { class: "admin-area-wrap" }, h("div", { class: "admin-area-box" }, labels, h("div", { class: "admin-area-inner" }, plot, dot, tip)), h("div", { class: "admin-axis" }, h("span", {}, when(t0)), h("span", {}, "now")));
  plot.addEventListener("pointermove", (e) => {
    const r = plot.getBoundingClientRect();
    const t = t0 + ((e.clientX - r.left) / r.width * W - left) / (W - left - 4) * (t1 - t0);
    let best = points[0];
    for (const p of points) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    dot.style.left = pct(x(best.t), W);
    dot.style.top = pct(y(best[key] || 0), H);
    dot.hidden = false;
    tip.hidden = false;
    tip.textContent = `${when(best.t)} · ${num(best[key])} ${label}${line ? ` · ${num(best[line])} ${lineLabel}` : ""}`;
    tip.style.left = `${Math.min(Math.max(e.clientX - r.left, 80), r.width - 80)}px`;
  });
  plot.addEventListener("pointerleave", () => {
    dot.hidden = true;
    tip.hidden = true;
  });
  return wrap;
}
function legend(items) {
  return h("div", { class: "admin-legend" }, items.map(([k, label]) => h("span", {}, h("span", { class: "admin-dot", dataset: { k } }), label)));
}
/**
 * cols: [header, render(row), { num, mono }]; onRow(row) makes rows clickable. The result has
 * add(row), which puts a new row on top (the live feed) and keeps at most `max` rows.
 */
function table(rows, cols, onRow, { max = 300, placeholder = "Nothing in this range." } = {}) {
  const row = (r) => {
    const tr = h(
      "tr",
      {},
      cols.map(([, render, o]) => {
        const td = h("td", {}, render(r));
        if (o?.num) td.classList.add("admin-num");
        if (o?.mono) td.classList.add("admin-mono");
        if (o?.clip) td.classList.add("admin-ellipsis");
        if (o?.wide) td.classList.add("admin-grow");
        return td;
      }),
    );
    if (onRow) {
      tr.dataset.click = "";
      tr.tabIndex = 0;
      tr.addEventListener("click", () => onRow(r));
      tr.addEventListener("keydown", (e) => isEnter(e) && onRow(r));
    }
    return tr;
  };
  const body = h("tbody", {}, rows.map(row));
  const grid = h(
    "table",
    { class: "admin-table" },
    h("thead", {}, h("tr", {}, cols.map(([head, , o]) => {
      const th = h("th", {}, head);
      if (o?.num) th.classList.add("admin-num");
      return th;
    }))),
    body,
  );
  const none = empty(placeholder);
  grid.hidden = !rows.length;
  const wrap = h("div", { class: "admin-table-wrap" }, rows.length ? null : none, grid);
  wrap.add = (r) => {
    none.remove();
    grid.hidden = false;
    const tr = row(r);
    tr.dataset.fresh = "";
    setTimeout(() => delete tr.dataset.fresh, 2400);
    body.prepend(tr);
    while (body.rows.length > max) body.lastElementChild.remove();
  };
  return wrap;
}
const isEnter = (e) => (e.key === "Enter" || e.keyCode === 13) && !e.isComposing;
// "5m ago" that stays true: the live feed's ticker (below) rewrites these every 20 seconds.
const since = (t) => h("span", { class: "admin-ago", dataset: { at: String(t) }, title: when(t) }, ago(t));
/**
 * A search box: Enter submits it (as a form, so phone keyboards' Go key and IME Enter work too),
 * and so does the button.
 */
function searchBox(input, label, open) {
  const go = h("button", { class: "admin-btn admin-primary", type: "submit" }, label);
  const form = h("form", { class: "admin-search", autocomplete: "off" }, input, go);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    open();
  });
  input.enterKeyHint = "search";
  return form;
}
function tags(list, hard = new Set()) {
  const items = (Array.isArray(list) ? list : parse(list, []) ?? []).map((s) => (typeof s === "string" ? s : s.id));
  if (!items.length) return h("span", { class: "admin-hint" }, "—");
  return h("div", { class: "admin-tags" }, items.map((s) => h("span", { class: "admin-tag", dataset: hard.has(s) ? { hard: "" } : {} }, s)));
}
const HARD = new Set(["hashrate-impossible", "nonce-not-from-zero", "automation-user-agent", "no-user-agent", "no-device-report", "navigator-webdriver", "automation-globals"]);
const outcomeTone = (o) => (o === "granted" ? "good" : o === "blocked" ? "bad" : o === "would-block" || o === "captcha-failed" ? "warn" : undefined);

// ------------------------------------------------------------------ drawer (details)

const drawer = $("drawer");
/** key: [label, value] for the header's "Copy ref" / "Copy code" button. */
let drawerKey = null;
function openDrawer(title, key, ...body) {
  $("drawerTitle").textContent = title;
  drawerKey = key;
  const b = $("drawerCopyKey");
  b.hidden = !key;
  if (key) {
    b.querySelector("span").textContent = `Copy ${key[0]}`;
    b.title = `Copy ${key[1]}`;
  }
  $("drawerBody").replaceChildren(...body);
  drawer.hidden = false;
  $("drawerClose").focus();
}
function closeDrawer() {
  drawer.hidden = true;
}
$("drawerClose").addEventListener("click", closeDrawer);
$("drawerCopy").addEventListener("click", async () => {
  const label = $("drawerCopy").querySelector("span");
  const ok = await copyText(`${$("drawerTitle").textContent}\n\n${$("drawerBody").innerText}`);
  label.textContent = ok ? "Copied" : "Copy failed";
  setTimeout(() => (label.textContent = "Copy all"), 1600);
});
$("drawerCopyKey").addEventListener("click", async () => {
  if (!drawerKey) return;
  const [name, value] = drawerKey;
  const label = $("drawerCopyKey").querySelector("span");
  label.textContent = (await copyText(value)) ? "Copied" : "Copy failed";
  setTimeout(() => drawerKey?.[1] === value && (label.textContent = `Copy ${name}`), 1600);
});
drawer.addEventListener("click", (e) => e.target === drawer && closeDrawer());
addEventListener("keydown", (e) => e.key === "Escape" && !drawer.hidden && closeDrawer());
function kv(pairs) {
  return h("dl", { class: "admin-kv" }, pairs.filter(([, v]) => v != null && v !== "").flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}
// ---- copy

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h("textarea", { value: text, style: { position: "fixed", opacity: "0" } });
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    area.remove();
    return ok;
  }
}
const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
function copyButton(getText, label = "Copy") {
  const b = h("button", { class: "admin-copy", type: "button" });
  const set = (text) => {
    b.innerHTML = COPY_ICON;
    b.append(text);
  };
  set(label);
  b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const ok = await copyText(getText());
    if (ok) b.dataset.done = "";
    set(ok ? "Copied" : "Copy failed");
    setTimeout(() => {
      delete b.dataset.done;
      set(label);
    }, 1600);
  });
  return b;
}

// ---- code boxes

/** Pretty JSON as DOM nodes (keys, strings, numbers, literals coloured). Never HTML strings: it's logged data. */
/** JSON.stringify(…, 2) with arrays of plain values on one line ([300, 301, 97], not one per line). */
const jsonText = (value) =>
  (JSON.stringify(value, null, 2) ?? String(value)).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (m, inner) => (inner.length < 160 ? `[${inner.replace(/\s*\n\s*/g, " ")}]` : m));
function prettyJson(value) {
  const text = jsonText(value);
  const out = [];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b(true|false|null)\b/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] && m[2]) out.push(h("span", { class: "admin-jk" }, m[1]), m[2]);
    else if (m[1]) out.push(h("span", { class: "admin-js" }, m[1]));
    else if (m[3]) out.push(h("span", { class: "admin-jn" }, m[3]));
    else out.push(h("span", { class: "admin-jl" }, m[4]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}
/** A titled box with a copy button. value: text, or anything JSON (shown pretty and coloured). */
function block(title, value) {
  const isText = typeof value === "string";
  const text = isText ? value : jsonText(value);
  return h(
    "section",
    { class: "admin-block" },
    h("div", { class: "admin-block-head" }, h("span", { class: "admin-block-title" }, title), copyButton(() => text)),
    h("pre", { class: "admin-pre" }, isText ? value : prettyJson(value)),
  );
}
function pre(value) {
  return block("Data", value);
}
function loading(where) {
  where.replaceChildren(empty("Loading…"));
}

async function showRef(ref) {
  openDrawer(`Request ${ref}`, ["ref", ref], empty("Loading…"));
  const data = await getJson(`/v1/api/session/admin/ref/${encodeURIComponent(ref)}`).catch((e) => ({ error: e.message }));
  if (!data || data.error) return $("drawerBody").replaceChildren(empty(data?.error ?? "No request with that ref (older than the log keeps, another server, or mistyped)."));
  const p = data.pass;
  const body = [
    kv([
      ["When", `${when(p.at)} (${ago(p.at)})`],
      ["Outcome", pill(p.outcome, outcomeTone(p.outcome))],
      ["Path", p.path],
      ["Score", p.score],
      ["Proof", p.elapsed_ms == null ? `${p.bits} bits · ${num(p.hashes)} hashes` : `${p.bits} bits · ${num(p.hashes)} hashes in ${num(p.elapsed_ms)} ms · ${num(p.rate)} hashes/s`],
      ["Device", deviceLink(p.device_id)],
      ["Network", p.ip_scope],
      ["Host", p.host],
    ]),
    h("h3", {}, "Signals"),
  ];
  const detail = parse(data.failures?.[0]?.detail, {});
  body.push(detail?.signals?.length ? table(detail.signals, [["Signal", (s) => h("span", { class: "admin-tag", dataset: s.hard ? { hard: "" } : {} }, s.id)], ["Weight", (s) => (s.hard ? "hard" : s.weight), { num: true }], ["Detail", (s) => (s.detail == null ? "" : typeof s.detail === "string" ? s.detail : JSON.stringify(s.detail)), { mono: true }]]) : tags(p.signals, HARD));
  for (const f of data.failures ?? []) {
    body.push(h("h3", {}, f.reason), kv([["IP", f.ip], ["User agent", f.ua], ["Logged", `${when(f.at)} (${ago(f.at)})`]]));
    // Everything but the signals already shown: for a CAPTCHA rejection, the provider's own verdict
    // (error codes, hostname, challenge time).
    const d = parse(f.detail, null);
    if (d && typeof d === "object") {
      const { signals, ...rest } = d;
      if (Object.keys(rest).length) body.push(block(f.reason.startsWith("server:") ? "Provider verdict and details" : "Details", rest));
    }
    if (f.device) body.push(block("Device report (from the browser)", parse(f.device)));
    if (f.headers) body.push(block("Request headers", parse(f.headers)));
  }
  $("drawerBody").replaceChildren(...body);
}
function refLink(ref) {
  if (!ref) return "—";
  const a = h("a", { href: "#", class: "admin-mono" }, ref);
  a.addEventListener("click", (e) => {
    e.preventDefault();
    showRef(ref);
  });
  return a;
}
function deviceLink(id) {
  if (!id) return "—";
  const a = h("a", { href: "#", class: "admin-mono" }, id);
  a.addEventListener("click", (e) => {
    e.preventDefault();
    showDevice(id);
  });
  return a;
}
async function showDevice(id) {
  openDrawer(`Device ${id}`, ["device id", id], empty("Loading…"));
  const data = await getJson(`/v1/api/session/admin/device/${encodeURIComponent(id)}?hours=720`).catch((e) => ({ error: e.message }));
  if (!data || data.error) return $("drawerBody").replaceChildren(empty(data?.error ?? "Nothing logged for this device."));
  const latest = data.failures.find((f) => f.device);
  $("drawerBody").replaceChildren(
    kv([
      ["Requests (30 days)", num(data.passes.length)],
      ["Blocked", num(data.passes.filter((p) => p.outcome === "blocked").length)],
      ["Networks", num(new Set(data.passes.map((p) => p.ip_scope)).size)],
      ["Last seen", data.passes[0] ? `${when(data.passes[0].at)} (${ago(data.passes[0].at)})` : "—"],
    ]),
    h("h3", {}, "Pass requests"),
    table(data.passes, [["When", (p) => ago(p.at)], ["Outcome", (p) => pill(p.outcome, outcomeTone(p.outcome))], ["Path", (p) => p.path], ["Score", (p) => num(p.score), { num: true }], ["Network", (p) => p.ip_scope, { mono: true }], ["Signals", (p) => tags(p.signals, HARD)]], (p) => p.ref && showRef(p.ref)),
    h("h3", {}, "Failures"),
    table(data.failures, [["When", (f) => ago(f.at)], ["Reason", (f) => f.reason], ["Source", (f) => f.source], ["Network", (f) => f.ip_scope, { mono: true }]]),
    ...(latest ? [block("Latest device report", parse(latest.device))] : []),
  );
}
async function showReport(code) {
  openDrawer(`Support code ${code}`, ["code", code], empty("Loading…"));
  const r = await getJson(`/v1/api/session/admin/reports/${encodeURIComponent(code)}`).catch((e) => ({ error: e.message }));
  if (!r || r.error) return $("drawerBody").replaceChildren(empty(r?.error ?? "No report with that code: it expired (an hour after it was made, unless opened) or the code is wrong."));
  const s = r.server ?? {};
  const recent = s.recent ?? {};
  // The browser's newest ref ("Ref: …" line, or the last "ref" in a step), to open or copy.
  const text = r.text ?? "";
  const ref = /^Ref: ([\w-]{4,})$/m.exec(text)?.[1] ?? [...text.matchAll(/"ref":"([\w-]{4,})"/g)].at(-1)?.[1] ?? null;
  if (ref) drawerKey = ["ref", ref], ($("drawerCopyKey").querySelector("span").textContent = "Copy ref"), ($("drawerCopyKey").hidden = false);
  $("drawerBody").replaceChildren(
    kv([
      ["Sent", `${when(r.at)} (${ago(r.at)})`],
      ["Status", r.saved ? pill("saved", "good") : pill("saved now", "good")],
      ["Host", r.host],
      ["Network", r.ip_scope],
      ["IP", r.ip],
      ["User agent", r.ua],
      ["Latest ref", ref ? refLink(ref) : null],
      ["Pass", s.pass ? `${s.pass.state}${s.pass.expiresAt ? " · expires " + new Date(s.pass.expiresAt).toLocaleString() : ""}` : "—"],
    ]),
    h("h3", {}, "This network's pass requests, the hour before"),
    table(recent.passes ?? [], [["When", (p) => ago(p.at)], ["Outcome", (p) => pill(p.outcome, outcomeTone(p.outcome))], ["Score", (p) => num(p.score), { num: true }], ["Device", (p) => deviceLink(p.device_id)], ["Signals", (p) => tags(p.signals, HARD)]], (p) => p.ref && showRef(p.ref)),
    h("h3", {}, "This network's failures, the hour before"),
    table(recent.failures ?? [], [["When", (f) => ago(f.at)], ["Reason", (f) => f.reason], ["Source", (f) => f.source], ["Device", (f) => deviceLink(f.device_id)]]),
    block("From the browser", r.text ?? ""),
    block("Request headers (upload)", s.headers ?? {}),
  );
}

// The blocked / CAPTCHA-failed list. One shape on Overview, Bot gate and in the live feed: every
// row opens its request (by ref), or its device when the row is older than refs.
const blockRow = (r) => ({ ...r, device: r.device ?? r.device_id, network: r.network ?? r.ip_scope });
const openBlock = (b) => (b.ref ? showRef(b.ref) : b.device ? showDevice(b.device) : null);
function blockTable(rows, opts) {
  return table(
    rows.map(blockRow),
    [
      ["When", (b) => since(b.at)],
      ["Outcome", (b) => pill(b.outcome, outcomeTone(b.outcome))],
      ["Path", (b) => b.path],
      ["Score", (b) => num(b.score), { num: true }],
      ["OS", (b) => b.os ?? "—"],
      ["Network", (b) => b.network ?? "—", { mono: true }],
      ["Signals", (b) => tags(b.signals, HARD), { wide: true }],
    ],
    openBlock,
    { placeholder: "No blocks or CAPTCHA failures in this range.", ...opts },
  );
}

// ------------------------------------------------------------------ live feed
// /v1/api/admin/live (index.js) pushes { type: "pass" | "failure" | "report", row } for each new row
// in the pass log. The open section's onLive gets them; the header shows whether the feed is up.

let onLive = null;
const liveDot = $("live");
function liveState(state, title) {
  liveDot.hidden = false;
  liveDot.dataset.state = state;
  liveDot.title = title;
  liveDot.querySelector("span").textContent = state === "on" ? "Live" : state === "connecting" ? "Connecting" : "Offline";
}
function connectLive(attempt = 0) {
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/v1/api/admin/live`;
  let ws;
  try {
    ws = new WebSocket(url);
  } catch {
    return liveState("off", "This browser couldn't open the live feed.");
  }
  let opened = false;
  liveState("connecting", "Connecting to the live feed");
  ws.addEventListener("open", () => {
    opened = true;
    attempt = 0;
    liveState("on", "New lines appear as they happen");
  });
  ws.addEventListener("message", (m) => {
    let e;
    try {
      e = JSON.parse(m.data);
    } catch {
      return;
    }
    if (e?.type === "hello" || !e?.row) return;
    if (e.type === "alert") raiseAlert(e.row);
    try {
      onLive?.(e);
    } catch (err) {
      console.warn("[admin] live update failed", err);
    }
  });
  ws.addEventListener("close", (e) => {
    // 4403: no longer an administrator. Otherwise retry, backing off to 30 s.
    if (e.code === 4403) return liveState("off", "Signed out of the administrator account");
    const wait = Math.min(30_000, 2000 * 2 ** (opened ? 0 : attempt));
    liveState("off", `Live feed offline; retrying in ${Math.round(wait / 1000)} s`);
    setTimeout(() => connectLive(opened ? 0 : attempt + 1), wait);
  });
}
// Watched user agents (index.js watchRequest: Lightspeed's crawlers). Each sighting stays on screen
// until dismissed, and the tab title says so while the tab is in the background.
const alertsBox = $("alerts");
const baseTitle = document.title;
let unseenAlerts = 0;
function raiseAlert(s) {
  const close = h("button", { class: "admin-btn admin-icon", type: "button", "aria-label": "Dismiss" }, "×");
  const open = h("button", { class: "admin-btn", type: "button" }, "Details");
  const el = h(
    "div",
    { class: "admin-alert" },
    h("span", { class: "admin-alert-dot", "aria-hidden": "true" }),
    h("div", { class: "admin-alert-text" },
      h("strong", {}, `${s.kind} spotted`),
      h("span", {}, ` ${s.host ?? ""}${s.path ?? ""} · ${s.ip ?? "?"} · ${when(s.at)}`),
      h("span", { class: "admin-alert-ua" }, s.ua ?? ""),
    ),
    open,
    close,
  );
  close.addEventListener("click", () => el.remove());
  open.addEventListener("click", () => showSighting(s));
  alertsBox.prepend(el);
  while (alertsBox.children.length > 5) alertsBox.lastElementChild.remove();
  if (document.hidden) document.title = `(${++unseenAlerts}) ${s.kind} spotted · ${baseTitle}`;
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  unseenAlerts = 0;
  document.title = baseTitle;
});
function showSighting(s) {
  openDrawer(`${s.kind} sighting`, ["user agent", s.ua ?? ""], kv([
    ["When", `${when(s.at)} (${ago(s.at)})`],
    ["Host", s.host],
    ["Path", s.path],
    ["IP", s.ip],
    ["Network", s.ip_scope],
  ]), block("User agent", s.ua ?? ""));
}
const sightingCols = [["When", (s) => since(s.at)], ["Agent", (s) => pill(s.kind, "bad")], ["Host", (s) => s.host || "—", { clip: true }], ["Path", (s) => s.path || "—", { mono: true, clip: true }], ["IP", (s) => s.ip || "—", { mono: true }], ["User agent", (s) => s.ua, { clip: true }]];

// Keeps the "… ago" times true without a reload.
setInterval(() => {
  for (const el of document.querySelectorAll("[data-at]")) el.textContent = ago(Number(el.dataset.at));
}, 20_000);

/** The "Live" card: one line per event, newest on top. */
function liveFeed(max = 200) {
  const kindOf = (e) => (e.type === "pass" ? e.row.outcome : e.type === "report" ? "support code" : "gate failure");
  const tone = (e) => (e.type === "report" ? "warn" : e.type === "failure" ? "warn" : outcomeTone(e.row.outcome));
  const what = (e) => (e.type === "pass" ? e.row.path : e.type === "report" ? e.row.code : e.row.reason);
  const t = table(
    [],
    [
      ["When", (e) => since(e.row.at)],
      ["Event", (e) => pill(kindOf(e), tone(e))],
      ["What", (e) => what(e), { mono: true }],
      ["Host", (e) => e.row.host ?? "—", { clip: true }],
      ["Network", (e) => e.row.ip_scope ?? "—", { mono: true }],
      ["Score", (e) => (e.type === "pass" ? num(e.row.score) : "—"), { num: true }],
      ["Signals", (e) => (e.type === "pass" ? tags(e.row.signals, HARD) : "—"), { wide: true }],
    ],
    (e) => (e.type === "report" ? showReport(e.row.code) : openBlock(blockRow(e.row))),
    { max, placeholder: "Waiting for new activity…" },
  );
  // Only the feed's own kinds: anything else on the socket (the traffic numbers, or a kind a newer
  // server sends to a page loaded before it) isn't a line here.
  const add = t.add;
  t.add = (e) => (e.type === "pass" || e.type === "report" || (e.type === "failure" && e.row.reason)) && add(e);
  return t;
}

// ------------------------------------------------------------------ sections

const hours = () => Number($("range").value) || 24;
let overview = null;

const SECTIONS = [
  { id: "overview", label: "Overview", render: renderOverview },
  { id: "traffic", label: "Traffic", render: renderTraffic },
  { id: "games", label: "Games", render: renderGames },
  { id: "members", label: "Members", when: () => overview?.accounts, render: renderMembers },
  { id: "gate", label: "Bot gate", when: () => overview?.pass, render: renderGate },
  { id: "codes", label: "Support codes", when: () => overview?.pass, render: renderCodes },
  { id: "lookup", label: "Lookup", when: () => overview?.pass, render: renderLookup },
  { id: "dusq", label: "Dusq survey", render: renderDusq },
  { id: "cloud", label: "Cloud games", when: () => overview?.astra, render: renderCloud },
  { id: "perks", label: "Role perks", render: renderPerks },
];
let current = (location.hash.slice(1) || "overview").split("/")[0];

function drawNav() {
  nav.replaceChildren(
    ...SECTIONS.filter((s) => !s.when || s.when()).map((s) => {
      const b = h("button", { class: "admin-tab", role: "tab", type: "button" }, s.label);
      b.setAttribute("aria-selected", String(s.id === current));
      b.addEventListener("click", () => select(s.id));
      return b;
    }),
  );
}
function select(id) {
  current = id;
  history.replaceState(null, "", `#${id}`);
  drawNav();
  render();
}
let renderToken = 0;
async function render() {
  const token = ++renderToken;
  onLive = null;
  const section = SECTIONS.find((s) => s.id === current && (!s.when || s.when())) ?? SECTIONS[0];
  current = section.id;
  loading(view);
  try {
    const nodes = await section.render();
    if (token !== renderToken) return;
    view.replaceChildren(...[nodes].flat().filter(Boolean));
    view.style.animation = "none";
    void view.offsetWidth;
    view.style.animation = "";
  } catch (err) {
    if (token !== renderToken) return;
    if (err.denied) return denied();
    view.replaceChildren(empty(err.message));
  }
}
function denied() {
  $("denied").hidden = false;
  nav.hidden = true;
  view.replaceChildren();
}

async function renderOverview() {
  const [traffic, gate, dusq, cloud, reports] = await Promise.all([
    getJson(`/v1/api/admin/metrics?hours=${hours()}`).catch(() => null),
    overview.pass ? getJson(`/v1/api/session/admin/stats?hours=${hours()}`).catch(() => null) : null,
    getJson("/v1/api/dusq/admin?format=json").catch(() => null),
    overview.astra ? getJson(`/v1/api/admin/cloud?days=${Math.max(1, Math.ceil(hours() / 24))}`).catch(() => null) : null,
    overview.pass ? getJson("/v1/api/session/admin/reports").catch(() => null) : null,
  ]);
  const out = [];
  const sum = (rows, pick) => (rows ?? []).reduce((s, r) => s + (pick(r) || 0), 0);
  const kpis = [];
  let online = null;
  if (traffic) {
    online = kpi(num(traffic.now.users), "online now", "good");
    kpis.push(online, kpi(num(traffic.visitors.at(-1)?.day === today() ? traffic.visitors.at(-1).visitors : 0), "visitors today"));
  }
  if (gate && !gate.unavailable) {
    const total = sum(gate.outcomes, (o) => o.requests);
    const blocked = sum(gate.outcomes, (o) => (o.outcome === "blocked" || o.outcome === "would-block" ? o.requests : 0));
    kpis.push(
      kpi(num(total), `pass requests, ${rangeLabel()}`),
      kpi(num(blocked), total ? `blocked (${Math.round((blocked / total) * 100)}%)` : "blocked", blocked ? "bad" : "good"),
      kpi(num(sum(gate.failures, (f) => (f.reason.startsWith("client:") || f.reason.startsWith("server:") ? f.count : 0))), "CAPTCHA failures", "warn"),
    );
  }
  if (reports) kpis.push(kpi(num(reports.filter((r) => !r.saved).length), "unopened support codes", reports.some((r) => !r.saved) ? "warn" : undefined));
  if (Array.isArray(dusq)) kpis.push(kpi(num(dusq.length), "Dusq survey answers"));
  if (cloud?.days?.length) kpis.push(kpi(num(sum(cloud.days, (d) => d.joins)), "cloud game joins"));
  out.push(h("div", { class: "admin-kpis" }, kpis));

  const facts = [
    ["Host", overview.host],
    ["Shadow", overview.version ?? "—"],
    ["shadow-ops", overview.ops ? `${overview.ops.commit} · ${ago(Date.parse(overview.ops.installedAt))}` : "not installed"],
    ["Up", overview.uptime],
    ["Node", overview.node],
  ];
  if (gate?.gate) facts.push(["Gate", `${gate.gate.bits} bits · CAPTCHA ${gate.gate.captcha}${gate.gate.fallbackBits ? " · fallback " + gate.gate.fallbackBits : ""} · risk ${gate.gate.risk} ≥${gate.gate.blockScore}`]);
  const grid = [card("This mirror", null, h("div", { class: "admin-facts" }, facts.map(([k, v]) => h("div", { class: "admin-fact" }, h("span", {}, k), h("b", {}, v)))))];
  if (traffic?.sightings?.length) grid.unshift(wide(card("Lightspeed sightings", "click for details · Traffic has the full list", table(traffic.sightings.slice(0, 5), sightingCols, showSighting))));
  if (traffic?.series?.length) grid.push(card("Online", `${rangeLabel()} · open Traffic for more`, areaChart(traffic.series, "users", { label: "people", start: Date.now() - hours() * 3_600_000, end: Date.now() })));
  if (gate?.hourly) grid.push(card("Pass requests", rangeLabel(), legend([["granted", "granted"], ["captcha", "CAPTCHA failed"], ["blocked", "blocked"]]), gateChart(gate)));
  let blocks = null;
  if (gate?.recentBlocks) {
    blocks = blockTable(gate.recentBlocks.slice(0, 8), { max: 8 });
    grid.push(wide(card("Latest blocks", "live · click for details", blocks)));
  }
  if (!overview.pass && online) onLive = (e) => e.type === "metrics" && setKpi(online, e.row.users);
  if (overview.pass) {
    const feed = liveFeed(40);
    grid.unshift(wide(card("Live", "new passes, gate failures and support codes while this page is open", feed)));
    onLive = (e) => {
      if (e.type === "metrics") return online && setKpi(online, e.row.users);
      feed.add(e);
      if (blocks && e.type === "pass" && e.row.outcome !== "granted") blocks.add(blockRow(e.row));
    };
  }
  out.push(h("div", { class: "admin-grid" }, grid));
  return out;
}
const rangeLabel = () => $("range").selectedOptions[0]?.textContent.toLowerCase() ?? "";
// One column per hour of the range (per 6 hours past 3 days), empty ones included, so a quiet
// stretch reads as quiet instead of the busy hours stretching across the chart.
function gateChart(gate) {
  const step = (gate.hours > 72 ? 6 : 1) * 3_600_000;
  const end = Math.floor(Date.now() / step) * step;
  const start = end - Math.ceil((gate.hours * 3_600_000) / step) * step + step;
  const cols = new Map();
  for (let t = start; t <= end; t += step) cols.set(t, { granted: 0, captcha: 0, blocked: 0 });
  for (const r of gate.hourly) {
    const c = cols.get(Math.floor(r.hour / step) * step);
    if (!c) continue;
    c.granted += r.granted || 0;
    c.captcha += r.captchaFailed || 0;
    c.blocked += r.blocked || 0;
  }
  return chart(
    [...cols].map(([t, segs]) => ({ label: when(t), segs })),
    ["granted", "captcha", "blocked"],
    [when(start), "now"],
  );
}

async function renderTraffic() {
  const m = await getJson(`/v1/api/admin/metrics?hours=${hours()}`);
  if (!m) return empty("Traffic numbers aren't available.");
  const n = m.now;
  const k = {
    users: kpi(num(n.users), "online now", "good"),
    windows: kpi(num(n.windows), `windows open · ${num(n.visible)} in front`),
    signedIn: kpi(num(n.signedIn), "signed in now"),
    gaming: kpi(num(n.gaming), "playing games now"),
    wisp: kpi(num(n.wisp), "proxy connections"),
  };
  const peak = kpi(num(m.peak?.users ?? 0), m.peak ? `peak · ${when(m.peak.at)}` : `peak, ${rangeLabel()}`, "warn");
  const todayVisitors = m.visitors.find((d) => d.day === today())?.visitors ?? 0;
  const series = m.series.slice();
  const chartCard = card("Online", `${rangeLabel()} · busiest minute per ${Math.round(m.step / 60000)} min · ${num(m.sessions)} windows opened · live`, legend([["users", "people"], ["windows", "windows"]]));
  let plot = areaChart(series, "users", { line: "windows", label: "people", lineLabel: "windows", start: Date.now() - hours() * 3_600_000, end: Date.now() });
  chartCard.append(plot);
  let hosts = table(n.byHost, hostCols, null, { placeholder: "Nobody has Shadow open right now." });
  const sightings = table(m.sightings ?? [], sightingCols, showSighting, { placeholder: "None yet. You'll get an alert at the top of this page if one shows up." });
  const hostsCard = card("Mirrors right now", "people and windows per domain", hosts);
  const days = m.visitors.slice(-30);
  const daily = chart(
    days.map((d) => ({ label: d.day, segs: { visitors: d.visitors } })),
    ["visitors"],
    [days[0]?.day ?? "", "today"],
  );
  onLive = (e) => {
    if (e.type === "alert") return sightings.add(e.row);
    if (e.type !== "metrics") return;
    const r = e.row;
    setKpi(k.users, r.users);
    setKpi(k.windows, r.windows);
    setKpi(k.signedIn, r.signedIn);
    setKpi(k.gaming, r.gaming);
    setKpi(k.wisp, r.wisp);
    // The newest bucket takes the busiest reading it sees; a new bucket starts every step.
    const t = Math.floor(r.at / m.step) * m.step;
    const last = series.at(-1);
    if (last && last.t === t) {
      last.users = Math.max(last.users, r.users);
      last.windows = Math.max(last.windows, r.windows);
    } else series.push({ t, users: r.users, windows: r.windows, visible: r.visible, sessions: 0 });
    const next = areaChart(series, "users", { line: "windows", label: "people", lineLabel: "windows", start: Date.now() - hours() * 3_600_000, end: Date.now() });
    plot.replaceWith(next);
    plot = next;
    const fresh = table(r.byHost, hostCols, null, { placeholder: "Nobody has Shadow open right now." });
    hosts.replaceWith(fresh);
    hosts = fresh;
  };
  return [
    h("div", { class: "admin-kpis" }, [k.users, k.signedIn, k.gaming, k.windows, k.wisp, peak]),
    h(
      "div",
      { class: "admin-grid" },
      wide(chartCard),
      wide(card("Visitors per day", `distinct people (network + browser), last 30 days · ${num(todayVisitors)} today (UTC)`, legend([["visitors", "visitors"]]), daily)),
      wide(card("Lightspeed sightings", "requests whose user agent names Lightspeed (only logged and alerted, served as usual) · last 90 days", sightings)),
      pair(hostsCard, card("How these are counted", null, h("p", { class: "admin-hint" }, "Each open Shadow window pings the server once a minute. People are distinct /24 networks + browsers among windows that pinged in the last 2½ minutes; visitors per day count the same, hashed with a daily salt. Proxy connections are open wisp sockets."))),
    ),
  ];
}
const hostCols = [["Domain", (r) => r.host || "—"], ["People", (r) => num(r.users), { num: true }], ["Windows", (r) => num(r.windows), { num: true }]];

// ------------------------------------------------------------------ games
// Players per game from the game page's minute pings (everyone, signed in or not), plus Astra's
// cloud game demand.
async function renderGames() {
  const days = Math.max(1, Math.ceil(hours() / 24));
  const [m, cloud] = await Promise.all([
    getJson(`/v1/api/admin/metrics?hours=${hours()}`),
    overview.astra ? getJson(`/v1/api/admin/cloud?days=${days}`).catch(() => null) : null,
  ]);
  if (!m) return empty("Game numbers aren't available.");
  const n = m.now;
  const k = {
    gaming: kpi(num(n.gaming), "playing now", "good"),
    titles: kpi(num(n.games.length), "games being played"),
  };
  const minutes = m.games.reduce((a, g) => a + g.minutes, 0);
  const nowBars = () => bars(n.games.slice(0, 15).map((g) => [g.label, g.players, `${num(g.players)} playing`]));
  let live = nowBars();
  const liveCard = card("Playing right now", "people per game · live", live);
  const chartCard = card("In games", `${rangeLabel()} · busiest minute per ${Math.round(m.step / 60000)} min`);
  let plot = areaChart(m.series, "gaming", { label: "in games", start: Date.now() - hours() * 3_600_000, end: Date.now() });
  chartCard.append(plot);
  const series = m.series.slice();
  onLive = (e) => {
    if (e.type !== "metrics") return;
    n.games = e.row.games ?? [];
    setKpi(k.gaming, e.row.gaming);
    setKpi(k.titles, n.games.length);
    const next = nowBars();
    live.replaceWith(next);
    live = next;
    const t = Math.floor(e.row.at / m.step) * m.step;
    const last = series.at(-1);
    if (last && last.t === t) last.gaming = Math.max(last.gaming ?? 0, e.row.gaming);
    else series.push({ t, gaming: e.row.gaming });
    const p = areaChart(series, "gaming", { label: "in games", start: Date.now() - hours() * 3_600_000, end: Date.now() });
    plot.replaceWith(p);
    plot = p;
  };
  const perDay = m.gameDays.slice(-30);
  const grid = [
    pair(liveCard, card("Most played", `${rangeLabel()} · minutes played`, bars(m.games.slice(0, 15).map((g) => [g.label, g.minutes, `${hoursOf(g.minutes)} · ${num(g.players)} players`])))),
    wide(chartCard),
    wide(card("Hours played per day", "all games, last 30 days", legend([["visitors", "hours"]]), chart(perDay.map((d) => ({ label: d.day, segs: { visitors: Math.round(d.minutes / 6) / 10 } })), ["visitors"], [perDay[0]?.day ?? "", "today"]))),
    wide(card("Every game", `${rangeLabel()} · players are distinct per day, added up across days`, table(m.games, [
      ["Game", (g) => g.label, { clip: true }],
      ["Playing now", (g) => num(n.games.find((x) => x.game === g.game)?.players ?? 0), { num: true }],
      ["Players", (g) => num(g.players), { num: true }],
      ["Played", (g) => hoursOf(g.minutes), { num: true }],
      ["Busiest minute", (g) => num(g.peak), { num: true }],
    ], null, { placeholder: "No game play logged in this range yet. Numbers start when people open games after this update." }))),
  ];
  if (cloud) {
    const sum = (key) => cloud.days.reduce((a, x) => a + (x[key] || 0), 0);
    grid.push(wide(card(
      `Cloud games (Astra)${cloud.enabled ? "" : " · off here"}`,
      `${days} day${days > 1 ? "s" : ""} · ${num(sum("joins"))} joins · ${num(sum("starts"))} started · ${num(sum("gaveUpInLine"))} gave up in line · open Cloud games for more`,
      h("div", { class: "admin-split" },
        h("div", {}, legend([["starts", "started"], ["joins", "joined the line"]]), chart(cloud.days.map((x) => ({ label: x.day, segs: { starts: x.starts, joins: Math.max(0, x.joins - x.starts) } })), ["starts", "joins"], [cloud.days[0]?.day ?? "", "today"])),
        bars(cloud.topGames.slice(0, 10).map((g) => [g.g, g.joins, `${num(g.joins)} joins · ${num(g.starts)} started`])),
      ),
    )));
  }
  return [h("div", { class: "admin-kpis" }, [k.gaming, k.titles, kpi(hoursOf(minutes), `played, ${rangeLabel()}`), kpi(m.games[0]?.label ?? "—", "top game")]), h("div", { class: "admin-grid" }, grid)];
}
const hoursOf = (minutes) => (minutes < 60 ? `${num(minutes)} min` : `${num(Math.round(minutes / 6) / 10)} h`);

// ------------------------------------------------------------------ members
async function renderMembers() {
  const [a, m] = await Promise.all([getJson("/v1/api/admin/members"), getJson(`/v1/api/admin/metrics?hours=${hours()}`)]);
  if (!a) return empty("Accounts aren't enabled on this server.");
  const online = kpi(num(m?.now.signedIn ?? a.online), "signed in now", "good");
  const daily = (rows, key, label) => {
    const byDay = new Map(rows.map((r) => [r.day, r[key]]));
    const list = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      list.push({ label: d, segs: { [label]: byDay.get(d) ?? 0 } });
    }
    return chart(list, [label], [list[0].label, "today"]);
  };
  const chartCard = card("Signed in", `${rangeLabel()} · busiest minute per ${Math.round((m?.step ?? 60000) / 60000)} min · live`);
  let plot = m ? areaChart(m.series, "signedIn", { label: "signed in", start: Date.now() - hours() * 3_600_000, end: Date.now() }) : empty("—");
  chartCard.append(plot);
  const series = m?.series.slice() ?? [];
  onLive = (e) => {
    if (e.type !== "metrics") return;
    setKpi(online, e.row.signedIn);
    const t = Math.floor(e.row.at / (m?.step ?? 60000)) * (m?.step ?? 60000);
    const last = series.at(-1);
    if (last && last.t === t) last.signedIn = Math.max(last.signedIn ?? 0, e.row.signedIn);
    else series.push({ t, signedIn: e.row.signedIn });
    const p = areaChart(series, "signedIn", { label: "signed in", start: Date.now() - hours() * 3_600_000, end: Date.now() });
    plot.replaceWith(p);
    plot = p;
  };
  const gameCols = [["Game", (g) => g.label || g.game, { clip: true }], ["Members", (g) => num(g.players), { num: true }], ["Played", (g) => hoursOf(Math.round((g.seconds || 0) / 60)), { num: true }]];
  return [
    h("div", { class: "admin-kpis" }, [
      kpi(num(a.total), "accounts"),
      online,
      kpi(num(a.active24h), "active today"),
      kpi(num(a.active7d), "active this week"),
      kpi(num(a.new7d), a.createdKnown < a.total ? "new this week (since tracking)" : "new this week"),
      kpi(num(a.linked), `Discord linked · ${num(a.premium)} premium · ${num(a.boosters)} boosters`),
    ]),
    h(
      "div",
      { class: "admin-grid" },
      wide(chartCard),
      wide(card("Members active per day", "signed-in members who had Shadow open, last 30 days", legend([["visitors", "members"]]), daily(m?.memberDays ?? [], "members", "visitors"))),
      wide(card("Sign-ups per day", "last 30 days (counted from this update on)", legend([["starts", "sign-ups"]]), daily(a.signups, "n", "starts"))),
      pair(
        card("Members' top games", "all time · from members' play history", table(a.games, gameCols)),
        card("Members' games this week", "played in the last 7 days", table(a.recentGames, gameCols)),
      ),
    ),
  ];
}

async function renderGate() {
  const g = await getJson(`/v1/api/session/admin/stats?hours=${hours()}`);
  if (!g || g.unavailable) return empty("The pass log isn't available on this server (SHADOW_PASS_LOG_DB).");
  const total = g.outcomes.reduce((s, o) => s + o.requests, 0);
  const blocks = blockTable(g.recentBlocks);
  const feed = liveFeed();
  onLive = (e) => {
    if (e.type === "metrics") return;
    feed.add(e);
    if (e.type === "pass" && e.row.outcome !== "granted") blocks.add(blockRow(e.row));
  };
  return [
    h("div", { class: "admin-kpis" }, [
      kpi(num(total), "pass requests"),
      ...["granted", "blocked", "would-block", "captcha-failed"].map((o) => {
        const n = g.outcomes.filter((x) => x.outcome === o).reduce((s, x) => s + x.requests, 0);
        return n || o === "granted" || o === "blocked" ? kpi(num(n), o.replace("-", " "), outcomeTone(o)) : null;
      }),
    ]),
    h(
      "div",
      { class: "admin-grid" },
      wide(card("Live", "every pass, gate failure and support code as it happens, while this page is open", feed)),
      wide(card("Blocks and CAPTCHA failures", "newest first · live · click for details", blocks)),
      wide(card("Over time", rangeLabel(), legend([["granted", "granted"], ["captcha", "CAPTCHA failed"], ["blocked", "blocked"]]), gateChart(g))),
      card("Outcomes", "by path", table(g.outcomes, [["Path", (o) => o.path], ["Outcome", (o) => pill(o.outcome, outcomeTone(o.outcome))], ["Requests", (o) => num(o.requests), { num: true }], ["Devices", (o) => num(o.devices), { num: true }], ["Avg score", (o) => o.avgScore ?? "—", { num: true }]])),
      card("Failures", "CAPTCHA and gate", bars(g.failures.map((f) => [f.reason, f.count, `${num(f.count)} · ${num(f.devices)} devices`]))),
      card("Risk signals", "how often each fired; red when it came with a block", bars(g.signals.map((s) => [s.signal, s.requests, `${num(s.requests)} · ${num(s.denied)} blocked`]), { tone: undefined })),
      card(
        "Solve speed per worker",
        "granted, low-score passes; caps must stay above max",
        table(g.rates, [["OS", (r) => r.os], ["Passes", (r) => num(r.passes), { num: true }], ["Median", (r) => num(r.p50) + "/s", { num: true }], ["95th", (r) => num(r.p95) + "/s", { num: true }], ["Max", (r) => num(r.max) + "/s", { num: true }]]),
      ),
      card("Devices to look at", "blocked, or seen on more than one network", table(g.devices, [["Device", (d) => d.device, { mono: true }], ["OS", (d) => d.os ?? "—"], ["Requests", (d) => num(d.requests), { num: true }], ["Blocked", (d) => num(d.blocked), { num: true }], ["Networks", (d) => num(d.networks), { num: true }], ["Max score", (d) => num(d.maxScore), { num: true }]], (d) => showDevice(d.device))),
      card("Networks", "/24 or /64", table(g.networks, [["Network", (n) => n.network, { mono: true }], ["Requests", (n) => num(n.requests), { num: true }], ["Blocked", (n) => num(n.blocked), { num: true }], ["Devices", (n) => num(n.devices), { num: true }]])),
    ),
  ];
}

async function renderCodes() {
  const rows = (await getJson("/v1/api/session/admin/reports")) ?? [];
  const input = h("input", { class: "admin-input", placeholder: "4-digit code", inputMode: "numeric", maxLength: 4 });
  const open = () => /^\d{4}$/.test(input.value.trim()) && showReport(input.value.trim());
  const recent = table(rows, codeCols, (r) => showReport(r.code), { placeholder: "No support codes yet. New ones show up here as they're sent." });
  onLive = (e) => e.type === "report" && recent.add(e.row);
  return h(
    "div",
    { class: "admin-grid" },
    wide(card("Open a code", "codes expire an hour after they're made; opening one saves it", searchBox(input, "Open", open))),
    wide(card("Recent codes", "newest first · live", recent)),
  );
}
const codeCols = [["Code", (r) => h("span", { class: "admin-code" }, r.code)], ["Sent", (r) => since(r.at)], ["Status", (r) => (r.saved ? pill("saved", "good") : pill(`expires in ${Math.max(1, Math.round((r.expires - Date.now()) / 60000))} min`, "warn"))], ["Network", (r) => r.ip_scope, { mono: true }], ["User agent", (r) => r.ua, { clip: true }]];

async function renderLookup() {
  const input = h("input", { class: "admin-input", placeholder: "Ref (7 chars), device id (16 hex) or support code (4 digits)" });
  const open = () => {
    const v = input.value.trim();
    if (/^\d{4}$/.test(v)) showReport(v);
    else if (/^[0-9a-f]{16}$/i.test(v)) showDevice(v.toLowerCase());
    else if (v) showRef(v);
  };
  setTimeout(() => input.focus());
  return h(
    "div",
    { class: "admin-grid" },
    wide(
      card(
        "Find a request, device or report",
        null,
        searchBox(input, "Look up", open),
        h("p", { class: "admin-hint" }, "A ref comes from a user's debug info (“failed … ref”). A device id comes from a ref or a report."),
      ),
    ),
  );
}

async function renderDusq() {
  const rows = await getJson("/v1/api/dusq/admin?format=json");
  if (!Array.isArray(rows)) return empty("No survey data.");
  const count = (pick) => {
    const m = new Map();
    for (const r of rows) for (const v of [pick(r)].flat()) if (v !== undefined && v !== null && v !== "") m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 15);
  };
  const by = (use) => rows.filter((r) => r.use === use).length;
  const interested = rows.filter((r) => r.use !== "no");
  const price = (p) => (p ? (p === "free" ? "Free only" : `$${p}/mo`) : undefined);
  return [
    h("div", { class: "admin-kpis" }, [
      kpi(num(rows.length), "answers"),
      kpi(num(by("yes")), "yes", "good"),
      kpi(num(by("maybe")), "maybe", "warn"),
      kpi(num(by("no")), "no", "bad"),
      kpi(num(interested.filter((r) => r.price && r.price !== "free").length), "would pay"),
      kpi(num(interested.filter((r) => r.contact).length), "left contact"),
    ]),
    h(
      "div",
      { class: "admin-grid" },
      card("Games and apps", null, bars(count((r) => r.games ?? []))),
      card("Price", null, bars(count((r) => price(r.price)))),
      card("Way to pay", null, bars(count((r) => r.payment ?? []))),
      card("Device", null, bars(count((r) => r.device?.os))),
      wide(
        card(
          "Latest respondents",
          null,
          h("div", { class: "admin-facts" }, h("a", { class: "admin-btn", href: "/v1/api/dusq/admin?format=csv" }, "Download CSV"), h("a", { class: "admin-btn", href: "/v1/api/dusq/admin?format=json", target: "_blank" }, "JSON")),
          h("div", { style: { height: "12px" } }),
          table(rows.slice(0, 200), [
            ["When", (r) => (r.at ? ago(Date.parse(r.at)) : "—")],
            ["Account", (r) => r.accountName ?? "anonymous"],
            ["Interest", (r) => pill(r.use + (r.partial ? " (partial)" : ""), r.use === "yes" ? "good" : r.use === "no" ? "bad" : "warn")],
            ["Price", (r) => price(r.price) ?? "—"],
            ["Games", (r) => [...(r.games ?? []), r.other].filter(Boolean).join(", ") || "—", { clip: true }],
            ["Hours played", (r) => (r.hoursPlayed != null ? r.hoursPlayed.toFixed(1) : "—"), { num: true }],
            ["Contact", (r) => r.contact ?? ""],
          ]),
        ),
      ),
    ),
  ];
}

async function renderCloud() {
  const days = Math.max(1, Math.ceil(hours() / 24));
  const d = await getJson(`/v1/api/admin/cloud?days=${days}`);
  if (!d) return empty("Cloud game stats are unavailable.");
  const off = d.enabled ? null : h("p", { class: "admin-hint" }, "Astra is off on this server (no ASTRA_SECRET_KEY, or SHADOW_ASTRA=off): this is the demand it logged before.");
  const sum = (k) => d.days.reduce((s, x) => s + (x[k] || 0), 0);
  return [
    off,
    h("div", { class: "admin-kpis" }, [
      kpi(num(sum("joins")), "joins"),
      kpi(num(sum("starts")), "games started", "good"),
      kpi(num(sum("gaveUpInLine")), "gave up in line", "warn"),
      kpi(num(sum("startFailed")), "failed starts", sum("startFailed") ? "bad" : undefined),
      kpi(num(Math.max(0, ...d.days.map((x) => x.peakConcurrent || 0))), "peak concurrent"),
    ]),
    h(
      "div",
      { class: "admin-grid" },
      wide(card("Per day", "joins and games started", legend([["starts", "started"], ["joins", "joined the line"]]), chart(d.days.map((x) => ({ label: x.day, segs: { starts: x.starts, joins: Math.max(0, x.joins - x.starts) } })), ["starts", "joins"], [d.days[0]?.day ?? "", "today"]))),
      pair(
      card("By hour of day", d.tz, legend([["joins", "joins"], ["starts", "starts"]]), chart(d.byHour.map((x) => ({ label: `${x.hour}:00`, segs: { starts: x.starts, joins: Math.max(0, x.joins - x.starts) } })), ["starts", "joins"], ["0:00", "23:00"])),
      card("Top games", null, bars(d.topGames.map((g) => [g.g, g.joins, `${num(g.joins)} joins · ${num(g.starts)} started`])))
      ),
      wide(
        card(
          "Days",
          null,
          table([...d.days].reverse(), [
            ["Day", (x) => x.day],
            ["Joins", (x) => num(x.joins), { num: true }],
            ["Players", (x) => num(x.uniqueClients), { num: true }],
            ["Started", (x) => num(x.starts), { num: true }],
            ["Failed", (x) => num(x.startFailed), { num: true }],
            ["Gave up", (x) => `${num(x.gaveUpInLine)} (${x.gaveUpRate}%)`, { num: true }],
            ["Median wait", (x) => (x.medianWaitSec == null ? "—" : `${x.medianWaitSec}s`), { num: true }],
            ["Median session", (x) => (x.medianSessionMin == null ? "—" : `${x.medianSessionMin} min`), { num: true }],
            ["Peak", (x) => num(x.peakConcurrent), { num: true }],
          ]),
        ),
      ),
    ),
  ];
}

// ------------------------------------------------------------------ role perks
// Which Discord roles unlock which perks. The rules live on the accounts server (feature -> groups,
// each with a revision); this edits them from a role's side. Every switch saves at once, one save
// at a time, so a burst of clicks can't race itself.
const PERKS_URL = "/v1/api/account/admin/perks";
const BUILTIN_GROUPS = [
  { id: "public", name: "Everyone", color: null, note: "Anyone, signed in or not" },
  { id: "boost", name: "Server boosters", color: "#f47fff", note: "Discord's booster flag" },
];
const perkState = { model: null, role: null, query: "", queue: Promise.resolve() };

async function postJson(url, body) {
  const r = await fetch(url, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) throw Object.assign(new Error("Administrator access required."), { denied: true });
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}

async function renderPerks() {
  const model = await getJson(PERKS_URL);
  if (!model) return empty("Accounts aren't enabled on this mirror, so there are no role perks to edit.");
  perkState.model = model;
  const groups = () => [...BUILTIN_GROUPS, ...model.roles];
  const find = (id) => groups().find((g) => g.id === id);
  if (!find(perkState.role)) perkState.role = model.roles[0]?.id ?? "public";
  const featureIds = Object.keys(model.features);
  const has = (f, id) => model.rules[f]?.groups.includes(id);
  const granted = (id) => featureIds.filter((f) => has(f, id)).length;
  const tint = (g) => g?.color || "var(--accent)";

  const status = h("p", { class: "admin-perk-status", role: "status" });
  const say = (text, tone) => {
    status.textContent = text || "";
    status.dataset.tone = tone || "";
  };
  const search = h("input", { class: "admin-input admin-perk-search", type: "search", placeholder: "Search roles", value: perkState.query, autocomplete: "off" });
  const list = h("div", { class: "admin-perk-roles", role: "listbox", "aria-label": "Roles" });
  const head = h("div", { class: "admin-perk-head" });
  const switches = h("div", { class: "admin-perk-list", role: "group" });
  const pane = h("div", { class: "admin-perk-pane" }, head, switches, status);

  // h() assigns style keys as properties, which skips custom properties: set those here.
  const colour = (node, g) => (node.style.setProperty("--c", tint(g)), node);
  function dot(g) {
    return colour(h("span", { class: "admin-perk-dot", dataset: g.color || g.id === "public" ? { on: "" } : {} }), g);
  }
  function drawList() {
    const q = perkState.query.trim().toLowerCase();
    const shown = groups().filter((g) => !q || g.name.toLowerCase().includes(q) || g.id.includes(q));
    list.replaceChildren(
      ...shown.map((g, i) => {
        const n = granted(g.id);
        const b = h(
          "button",
          { class: "admin-perk-role", type: "button", role: "option", title: BUILTIN_GROUPS.includes(g) ? g.note : g.id, dataset: { sep: i && BUILTIN_GROUPS.includes(shown[i - 1]) && !BUILTIN_GROUPS.includes(g) ? "1" : "" } },
          dot(g),
          h("span", { class: "admin-perk-name" }, g.name),
          h("span", { class: "admin-perk-count", dataset: n ? { on: "" } : {} }, String(n)),
        );
        colour(b, g).setAttribute("aria-selected", String(g.id === perkState.role));
        b.addEventListener("click", () => {
          perkState.role = g.id;
          drawList();
          drawPane();
        });
        return b;
      }),
    );
    if (!shown.length) list.append(empty("No roles match."));
  }
  function drawPane() {
    const g = find(perkState.role);
    pane.style.setProperty("--role", tint(g));
    head.replaceChildren(
      dot(g),
      h("div", { class: "admin-perk-title" }, h("strong", {}, g.name), h("span", { class: "admin-hint" }, BUILTIN_GROUPS.includes(g) ? g.note : `Role ${g.id}`)),
      h("span", { class: "admin-perk-sum" }, `${granted(g.id)} of ${featureIds.length} perks`),
    );
    switches.replaceChildren(
      ...featureIds.map((f) => {
        const box = h("input", { type: "checkbox", class: "admin-perk-box" });
        box.checked = has(f, g.id);
        const everyone = g.id !== "public" && has(f, "public");
        const row = h(
          "label",
          { class: "admin-perk-row", dataset: { feature: f } },
          box,
          h("span", { class: "admin-switch", "aria-hidden": "true" }),
          h("span", { class: "admin-perk-label" }, model.features[f]),
          everyone ? h("span", { class: "admin-perk-tag", title: "Everyone already has this, so this switch changes nothing" }, "Everyone") : null,
        );
        box.addEventListener("change", () => save(f, g.id, box.checked, row, box));
        return row;
      }),
    );
  }
  function save(feature, id, on, row, box) {
    row.dataset.state = "saving";
    perkState.queue = perkState.queue.then(async () => {
      let ok = false;
      try {
        const set = new Set(model.rules[feature].groups);
        on ? set.add(id) : set.delete(id);
        model.rules = await postJson(PERKS_URL, { feature, groups: [...set], revision: model.rules[feature].revision });
        say(`Saved · ${model.features[feature]} ${on ? "on" : "off"} for ${find(id)?.name ?? id}`, "good");
        ok = true;
      } catch (err) {
        box.checked = !on;
        row.dataset.state = "";
        if (err.status === 409) {
          const fresh = await getJson(PERKS_URL).catch(() => null);
          if (fresh) Object.assign(model, fresh);
          say("Another admin changed this perk. Reloaded, try again.", "bad");
        } else say(err.message, "bad");
      } finally {
        drawList();
        if (perkState.role === id) {
          // The "Everyone" tags and the count change with each save.
          drawPane();
          if (ok) [...switches.children].find((r) => r.dataset.feature === feature)?.setAttribute("data-state", "saved");
        }
      }
    });
  }
  search.addEventListener("input", () => {
    perkState.query = search.value;
    drawList();
  });
  search.addEventListener("keydown", (e) => {
    if (!isEnter(e)) return;
    e.preventDefault();
    list.querySelector("button")?.click();
  });
  drawList();
  drawPane();
  return h(
    "div",
    { class: "admin-grid" },
    wide(
      card(
        "Role perks",
        `Discord server ${model.guild} · ${model.roles.length} roles · saves as you toggle`,
        h("div", { class: "admin-perks" }, h("div", { class: "admin-perk-side" }, search, list), pane),
      ),
    ),
  );
}
function openAccount(e) {
  e?.preventDefault();
  if (shell?.createTab) shell.createTab("shadow://login");
  else location.href = "/"; // the whole-window dashboard: back to Shadow, where My Account opens
}
$("openAccount").addEventListener("click", openAccount);

// ------------------------------------------------------------------ start

$("refresh").addEventListener("click", async () => {
  const b = $("refresh");
  b.dataset.busy = "";
  await render();
  delete b.dataset.busy;
});
$("range").addEventListener("change", render);
// In a Shadow tab: a button to take the whole window.
if (framed) {
  const fs = $("fullscreen");
  fs.hidden = false;
  fs.addEventListener("click", () => {
    try {
      window.top.location.href = location.pathname + location.hash;
    } catch {
      window.open(location.href, "_blank");
    }
  });
}

try {
  overview = await getJson("/v1/api/admin/overview");
  if (!overview) throw Object.assign(new Error(), { denied: true });
  $("adminHost").textContent = `${overview.host} · administrator`;
  drawNav();
  await render();
  if (overview.pass) connectLive();
} catch (err) {
  if (err.denied) denied();
  else view.replaceChildren(empty(err.message));
}
