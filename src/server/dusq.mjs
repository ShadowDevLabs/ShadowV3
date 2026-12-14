// Signed-in survey answers are stored in the accounts database. Existing anonymous
// JSONL responses stay available in the admin report and exports.
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { rateLimit } from "./ratelimit.js";

const USE = new Set(["yes", "maybe", "no"]);
const PRICES = new Set(["free", "2", "5", "10", "15+"]);
const clip = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n) : "");
const list = (v, max, n) => (Array.isArray(v) ? [...new Set(v.map((x) => clip(x, n)).filter(Boolean))].slice(0, max) : []);

/** What kind of device, from the browser's own report and its user agent. */
function device(body, ua = "") {
  const d = body && typeof body === "object" ? body : {};
  const os = /CrOS/.test(ua) ? "chromeos"
    : /Android/.test(ua) ? "android"
    : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && d.touch) ? "ios"
    : /Windows/.test(ua) ? "windows"
    : /Mac OS X/.test(ua) ? "mac"
    : /Linux/.test(ua) ? "linux" : "other";
  const browser = /Edg\//.test(ua) ? "edge" : /OPR\//.test(ua) ? "opera" : /Firefox\//.test(ua) ? "firefox"
    : /Chrome\//.test(ua) ? "chrome" : /Safari\//.test(ua) ? "safari" : "other";
  const num = (x, max) => (Number.isFinite(x) && x > 0 && x < max ? Math.round(x) : undefined);
  return {
    os,
    browser,
    mobile: !!d.mobile || /Mobi|Android|iPhone/.test(ua),
    screen: [num(d.width, 20000), num(d.height, 20000)].every(Boolean) ? `${num(d.width, 20000)}x${num(d.height, 20000)}` : undefined,
    memory: num(d.memory, 1025),
    cores: num(d.cores, 1025),
  };
}

const sameKey = (a, b) => {
  if (!a || !b) return false;
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const csvCell = (v) => {
  let s = Array.isArray(v) ? v.join("; ") : v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // no formulas when opened in a spreadsheet
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function dusqRouter({ file, survey, adminKey = process.env.SHADOW_DUSQ_KEY, isAdmin = async () => false } = {}) {
  const router = express.Router();

  function readLegacy() {
    if (!existsSync(file)) return [];
    const out = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch {}
    }
    // A browser that answered again (finished after a partial answer): keep its latest.
    const byId = new Map();
    for (const r of out) byId.set(r.id || Symbol(), r);
    return [...byId.values()];
  }
  async function respondent(req, res, next) {
    res.set("Cache-Control", "private, no-store");
    if (req.get("sec-fetch-site") && req.get("sec-fetch-site") !== "same-origin") return res.sendStatus(403);
    req.respondent = await survey?.status(req);
    if (!req.respondent) return res.sendStatus(401);
    next();
  }
  router.get("/status", respondent, (req, res) => res.json(req.respondent));
  router.post("/", respondent, express.json({ limit: "8kb" }), (req, res) => {
    const b = req.body ?? {};
    // The client echoes the account shown the form. A session switch must not misattribute it.
    if (b.accountId !== req.respondent.accountId) return res.sendStatus(409);
    if (req.respondent.complete) return res.sendStatus(204);
    const use = clip(b.use, 8);
    if (!USE.has(use)) return res.status(400).json({ error: "Missing answer." });
    const price = PRICES.has(b.price) ? b.price : undefined;
    const record = {
      at: new Date().toISOString(),
      use,
      partial: !!b.partial || undefined,
      games: use === "no" ? undefined : list(b.games, 30, 60),
      other: use === "no" ? undefined : clip(b.other, 300) || undefined,
      price: use === "no" ? undefined : price,
      // Asked before the price, so who can pay at all is known whatever they answer there.
      payment: use === "no" ? undefined : list(b.payment, 8, 30),
      contact: use === "no" ? undefined : clip(b.contact, 120) || undefined,
      host: clip(req.headers.host, 120),
      device: device(b.device, req.get("user-agent") ?? ""),
    };
    try {
      survey.save(req.respondent.accountId, record);
    } catch (err) {
      if (err.publicStatus === 429) return res.status(429).json({ error: err.message });
      throw err;
    }
    res.status(204).end();
  });

  // Limited so the key can't be guessed by brute force.
  router.get("/admin", rateLimit(20, "Too many attempts; try again in a minute."), async (req, res) => {
    const ok = sameKey(req.query.key || req.get("x-dusq-key"), adminKey) || (await Promise.resolve().then(() => isAdmin(req)).catch(() => false));
    res.set("Cache-Control", "no-store");
    if (!ok) return res.status(403).type("text").send("Sign in as a Shadow administrator on this site, or add ?key=SHADOW_DUSQ_KEY.");
    const rows = [...readLegacy(), ...(survey?.rows() ?? [])].sort((a, b) => b.at.localeCompare(a.at));
    if (req.query.format === "json") return res.json(rows);
    const cols = ["at", "v", "accountId", "accountName", "gamesPlayed", "totalPlays", "hoursPlayed", "playHistory", "use", "partial", "games", "other", "price", "payment", "contact", "host", "os", "browser", "mobile", "screen"];
    if (req.query.format === "csv") {
      const lines = [cols.join(",")];
      for (const r of rows) {
        const flat = { ...r.device, ...r, playHistory: r.playHistory && JSON.stringify(r.playHistory) };
        lines.push(cols.map((c) => csvCell(flat[c])).join(","));
      }
      return res.type("text/csv").attachment("dusq-interest.csv").send(lines.join("\n"));
    }
    const count = (pick) => {
      const m = new Map();
      for (const r of rows) for (const v of [pick(r)].flat()) if (v !== undefined && v !== "") m.set(v, (m.get(v) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1]);
    };
    const table = (title, entries) => `<section><h2>${esc(title)}</h2>${entries.length ? `<table>${entries.slice(0, 25).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td><td><i style="width:${Math.round((n / Math.max(1, rows.length)) * 100)}%"></i></td></tr>`).join("")}</table>` : "<p>None yet.</p>"}</section>`;
    function respondentRow(r) {
      const history = (r.playHistory ?? []).map((g) => esc(g.label || g.game) + " · " + esc(g.hours.toFixed(2)) + " h");
      const details = [
        ["Requested", [...(r.games ?? []), r.other].filter(Boolean).join(", ")],
        ["Price", r.price === "free" ? "Free only" : r.price && "$" + r.price + "/mo"],
        ["Payment", (r.payment ?? []).join(", ")], ["Contact", r.contact],
      ].filter(([, value]) => value).map(([label, value]) => esc(label) + ": " + esc(value));
      return `<tr><td>${esc(r.accountName ?? "Legacy anonymous")}</td>
        <td>${esc(r.use)}${r.partial ? " (partial)" : ""}${details.length ? "<details><summary>Answers</summary>" + details.join("<br>") + "</details>" : ""}</td>
        <td>${esc(r.gamesPlayed ?? "—")}</td><td>${esc(r.totalPlays ?? "—")}</td><td>${esc(r.hoursPlayed?.toFixed(2) ?? "—")}</td>
        <td>${history.length ? "<details><summary>By game</summary>" + history.join("<br>") + "</details>" : "—"}</td></tr>`;
    }
    const interested = rows.filter((r) => r.use !== "no");
    const keyParam = req.query.key ? `&key=${encodeURIComponent(req.query.key)}` : "";
    res.type("html").send(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Dusq interest</title>
<style>body{font:14px/1.5 system-ui,sans-serif;background:#0b0d14;color:#e8e9ef;margin:0;padding:28px;max-width:1100px}h1{margin:0 0 4px}a{color:#9db4ff}.top{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0}.top div{background:#151926;border:1px solid #262c3f;border-radius:12px;padding:12px 16px}.top b{display:block;font-size:24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}section{background:#121521;border:1px solid #232838;border-radius:12px;padding:12px 16px}h2{font-size:14px;margin:0 0 8px;color:#aab}table{width:100%;border-collapse:collapse}td{padding:3px 0}td:nth-child(2){text-align:right;padding:0 8px;width:1%}td:nth-child(3){width:35%}td i{display:block;height:6px;border-radius:3px;background:#6d7cff}.list td{border-top:1px solid #232838;padding:6px 8px 6px 0;vertical-align:top}.list{margin-top:14px}</style>
<h1>Dusq interest</h1><div>Export: <a href="?format=csv${keyParam}">CSV</a> · <a href="?format=json${keyParam}">JSON</a></div>
<div class=top><div><b>${rows.length}</b>answers</div><div><b>${rows.filter((r) => r.use === "yes").length}</b>yes</div><div><b>${rows.filter((r) => r.use === "maybe").length}</b>maybe</div><div><b>${rows.filter((r) => r.use === "no").length}</b>no</div><div><b>${interested.filter((r) => r.price && r.price !== "free").length}</b>would pay</div><div><b>${interested.filter((r) => r.contact).length}</b>left contact</div></div>
<div class=grid>${table("Games and apps", count((r) => r.games ?? []))}${table("Price", count((r) => (r.price ? (r.price === "free" ? "Free only" : "$" + r.price + "/mo") : undefined)))}${table("Way to pay", count((r) => r.payment ?? []))}${table("Device", count((r) => r.device?.os))}${table("Browser", count((r) => r.device?.browser))}${table("Mobile", count((r) => (r.device ? (r.device.mobile ? "mobile" : "desktop") : undefined)))}</div>
<section class=list><h2>Latest respondents</h2><table><thead><tr><th>Account</th><th>Interest</th><th>Games played</th><th>Opens</th><th>Hours</th><th>Play history</th></tr></thead><tbody>${rows.slice(0, 200).map(respondentRow).join("")}</tbody></table></section>
<section class=list><h2>Latest with contact or comments</h2><table>${interested.filter((r) => r.contact || r.other).slice(0, 200).map((r) => `<tr><td>${esc(r.accountName ?? "Legacy anonymous")}</td><td>${esc(r.at.slice(0, 16).replace("T", " "))}</td><td>${esc(r.use)}</td><td>${esc(r.contact ?? "")}</td><td>${esc((r.games ?? []).join(", "))}${r.other ? " · " + esc(r.other) : ""}</td><td>${esc(r.price ? (r.price === "free" ? "free" : "$" + r.price) : "")} ${esc((r.payment ?? []).join(", "))}</td></tr>`).join("") || "<tr><td>None yet.</td></tr>"}</table></section>`);
  });

  return router;
}
