// Dusq interest survey: answers from the shell's "Play Android games in your browser" prompt
// (public/assets/js/shell-prompts.js), one JSON line each in data/dusq-interest.jsonl.
//
//   POST /v1/api/dusq          one answer (rate-limited per IP, one per browser via its id)
//   GET  /v1/api/dusq/admin    counts and the latest answers; ?format=csv or ?format=json to export
//
// The admin view is open to Shadow administrators (signed in on this mirror) and to anyone with
// SHADOW_DUSQ_KEY, given as ?key= or an X-Dusq-Key header.
import express from "express";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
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

export function dusqRouter({ file, adminKey = process.env.SHADOW_DUSQ_KEY, isAdmin = async () => false } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const router = express.Router();
  const seen = new Set(); // browser ids already answered, this process

  function readAll() {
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
  for (const r of readAll()) if (r.id && !r.partial) seen.add(r.id);

  router.post("/", rateLimit(6, "Too many answers."), express.json({ limit: "8kb" }), (req, res) => {
    const b = req.body ?? {};
    if (req.get("sec-fetch-site") && req.get("sec-fetch-site") !== "same-origin") return res.sendStatus(403);
    const use = clip(b.use, 8);
    if (!USE.has(use)) return res.status(400).json({ error: "Missing answer." });
    const id = /^[a-z0-9]{8,40}$/i.test(b.id) ? b.id : undefined;
    if (id && seen.has(id)) return res.status(204).end();
    const price = PRICES.has(b.price) ? b.price : undefined;
    const record = {
      at: new Date().toISOString(),
      id,
      use,
      partial: !!b.partial || undefined,
      games: use === "no" ? undefined : list(b.games, 30, 60),
      other: use === "no" ? undefined : clip(b.other, 300) || undefined,
      price: use === "no" ? undefined : price,
      payment: price && price !== "free" ? list(b.payment, 6, 30) : undefined,
      contact: use === "no" ? undefined : clip(b.contact, 120) || undefined,
      host: clip(req.headers.host, 120),
      device: device(b.device, req.get("user-agent") ?? ""),
    };
    appendFileSync(file, JSON.stringify(record) + "\n");
    if (id && !record.partial) seen.add(id);
    res.status(204).end();
  });

  router.get("/admin", async (req, res) => {
    const ok = sameKey(req.query.key || req.get("x-dusq-key"), adminKey) || (await Promise.resolve().then(() => isAdmin(req)).catch(() => false));
    res.set("Cache-Control", "no-store");
    if (!ok) return res.status(403).type("text").send("Sign in as a Shadow administrator on this site, or add ?key=SHADOW_DUSQ_KEY.");
    const rows = readAll().reverse();
    if (req.query.format === "json") return res.json(rows);
    const cols = ["at", "use", "partial", "games", "other", "price", "payment", "contact", "host", "os", "browser", "mobile", "screen"];
    if (req.query.format === "csv") {
      const lines = [cols.join(",")];
      for (const r of rows) lines.push(cols.map((c) => csvCell(c in (r.device ?? {}) && !(c in r) ? r.device[c] : r[c])).join(","));
      return res.type("text/csv").attachment("dusq-interest.csv").send(lines.join("\n"));
    }
    const count = (pick) => {
      const m = new Map();
      for (const r of rows) for (const v of [pick(r)].flat()) if (v !== undefined && v !== "") m.set(v, (m.get(v) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1]);
    };
    const table = (title, entries) => `<section><h2>${esc(title)}</h2>${entries.length ? `<table>${entries.slice(0, 25).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td><td><i style="width:${Math.round((n / Math.max(1, rows.length)) * 100)}%"></i></td></tr>`).join("")}</table>` : "<p>None yet.</p>"}</section>`;
    const interested = rows.filter((r) => r.use !== "no");
    const keyParam = req.query.key ? `&key=${encodeURIComponent(req.query.key)}` : "";
    res.type("html").send(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Dusq interest</title>
<style>body{font:14px/1.5 system-ui,sans-serif;background:#0b0d14;color:#e8e9ef;margin:0;padding:28px;max-width:1100px}h1{margin:0 0 4px}a{color:#9db4ff}.top{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0}.top div{background:#151926;border:1px solid #262c3f;border-radius:12px;padding:12px 16px}.top b{display:block;font-size:24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}section{background:#121521;border:1px solid #232838;border-radius:12px;padding:12px 16px}h2{font-size:14px;margin:0 0 8px;color:#aab}table{width:100%;border-collapse:collapse}td{padding:3px 0}td:nth-child(2){text-align:right;padding:0 8px;width:1%}td:nth-child(3){width:35%}td i{display:block;height:6px;border-radius:3px;background:#6d7cff}.list td{border-top:1px solid #232838;padding:6px 8px 6px 0;vertical-align:top}.list{margin-top:14px}</style>
<h1>Dusq interest</h1><div>Export: <a href="?format=csv${keyParam}">CSV</a> · <a href="?format=json${keyParam}">JSON</a></div>
<div class=top><div><b>${rows.length}</b>answers</div><div><b>${rows.filter((r) => r.use === "yes").length}</b>yes</div><div><b>${rows.filter((r) => r.use === "maybe").length}</b>maybe</div><div><b>${rows.filter((r) => r.use === "no").length}</b>no</div><div><b>${interested.filter((r) => r.price && r.price !== "free").length}</b>would pay</div><div><b>${interested.filter((r) => r.contact).length}</b>left contact</div></div>
<div class=grid>${table("Games and apps", count((r) => r.games ?? []))}${table("Price", count((r) => (r.price ? (r.price === "free" ? "Free only" : "$" + r.price + "/mo") : undefined)))}${table("Payment", count((r) => r.payment ?? []))}${table("Device", count((r) => r.device?.os))}${table("Browser", count((r) => r.device?.browser))}${table("Mobile", count((r) => (r.device ? (r.device.mobile ? "mobile" : "desktop") : undefined)))}</div>
<section class=list><h2>Latest with contact or comments</h2><table>${interested.filter((r) => r.contact || r.other).slice(0, 200).map((r) => `<tr><td>${esc(r.at.slice(0, 16).replace("T", " "))}</td><td>${esc(r.use)}</td><td>${esc(r.contact ?? "")}</td><td>${esc((r.games ?? []).join(", "))}${r.other ? " · " + esc(r.other) : ""}</td><td>${esc(r.price ? (r.price === "free" ? "free" : "$" + r.price) : "")} ${esc((r.payment ?? []).join(", "))}</td></tr>`).join("") || "<tr><td>None yet.</td></tr>"}</table></section>`);
  });

  return router;
}
