// Dummy accounts for npm run dev, so the account page and everything that depends on being signed in can
// be seen on localhost: the real service needs HTTPS origins and Discord. Never loaded in production.
//
// Any username and password signs in, and Link / Unlink Discord turns Premium on and off; so do
// localhost:9090/?premium and /?free, which sign in too. Who is signed in lives in a cookie, so it survives the restarts of node --watch. Passwords are neither checked nor kept.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import express from "express";
import { permissionStore, premiumRolesOf } from "./accounts/permissions.mjs";
import { premiumOffer } from "./accounts/premium.mjs";
import { musicLibrary } from "./accounts/music.mjs";

const API = "/v1/api/account";
const COOKIE = "shadow-dev-account";
const asset = (name) => fileURLToPath(new URL(name, import.meta.url));

/** The file with its login-site addresses pointed here. Throws when one is gone, instead of half working. */
function adapt(file, swaps) {
  return swaps.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw Error(`dev-accounts: accounts/${file} no longer has ${from}`);
    return text.replaceAll(from, to);
  }, readFileSync(asset("accounts/" + file), "utf8"));
}
// The page is its own login site here (not a frame of one), and talks to the shell around it directly.
const page = () => adapt("account.html", [
  ['href="/themes.css" />', 'href="/css/themes.css" /><script type="module" src="/assets/js/themes.js"></script>'],
  ["/account.css", API + "/dev/account.css"],
  ["/account.js", API + "/dev/account.js"],
  ["/brand.png", "/assets/imgs/icons/logo.png"],
]);
const script = () => adapt("account.js", [
  ["fetch(path,", `fetch("${API}/dev" + path,`],
  ['history.replaceState(null, "", "/")', "void 0"],
  ['embedded && send("account-changed")', "parent.shadowAccount?.refresh()"],
  ["if (embedded) connectMirror();", 'el("mirror").textContent = "Signed in on " + location.hostname;'],
  ['(embedded ? send("open-premium") : location.assign(status.upgrade))', 'import("/assets/js/premium.js").then((m) => m.openPremium())'],
  ["if (lastPerks) changed();", "changed();"],
  ["/brand.png", "/assets/imgs/icons/logo.png"],
]);

const styles = () => adapt("account.css", [["/poppins-", API + "/dev/poppins-"]]);

// Its page is in the private shadowdesk repo, and needs the real account server.
const NO_DESKTOPS = `<!doctype html><title>Desktops</title><link rel="stylesheet" href="/css/themes.css"><script type="module" src="/assets/js/themes.js"></script>
<body style="margin:0;min-height:100vh;display:grid;place-content:center;padding:24px;background:var(--background);color:var(--text);font:16px/1.6 var(--font)">
<p style="max-width:46ch">Desktops can't run on localhost: its page is in the private shadowdesk repo and it needs the real account server.</p>`;

const topGames = [
  { game: "arsenic/sky-riders", label: "Sky Riders", plays: 42, seconds: 31_400 },
  { game: "gn/33", label: "Game 33", plays: 17, seconds: 9_800 },
  { game: "shelf/seraph/seraph/sm64", label: "Super Mario 64", plays: 9, seconds: 5_100 },
];

export function devAccounts(env = process.env) {
  // The real perk rules, in memory.
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT UNIQUE, roles TEXT)");
  const premiumRoles = premiumRolesOf([]);
  const { evaluate } = permissionStore(db, premiumRoles);
  const offer = premiumOffer({ env, desktops: true, evaluate, premiumRoles });
  let favorites = topGames.slice(0, 2).map(({ game, label }) => ({ game, label }));

  /** Who is signed in, or null. */
  const memberOf = (req) => {
    const [, linked, name] = /^([01])(\w{3,32})$/.exec(req.cookies[COOKIE] ?? "") ?? [];
    return name ? { name, linked: linked === "1", permissions: evaluate(new Set(["public", ...(linked === "1" ? premiumRoles : [])])) } : null;
  };
  const remember = (res, name, linked) => res.cookie(COOKIE, Number(linked) + name, { httpOnly: true, sameSite: "lax", path: "/" });
  const games = () => ({
    topGame: topGames[0], topGames, favorites,
    gameTotals: { games: topGames.length, plays: topGames.reduce((n, g) => n + g.plays, 0), seconds: topGames.reduce((n, g) => n + g.seconds, 0) },
  });

  const app = express.Router();
  const router = express.Router();
  app.use(cookieParser());
  app.get("/", (req, res, next) => {
    const premium = "premium" in req.query;
    if (!premium && !("free" in req.query)) return next();
    remember(res, memberOf(req)?.name ?? "tester", premium).redirect("/");
  });
  app.use(API, router);
  /** Whether this visitor has the perk `feature`, as accounts().allowed. */
  app.allowed = async (req, feature) => !!memberOf(req)?.permissions[feature];
  router.use(express.json({ limit: "64kb" }), (req, res, next) => {
    res.set("Cache-Control", "no-store");
    req.member = memberOf(req);
    next();
  });
  const signedIn = (req, res, next) => (req.member ? next() : res.status(401).json({ error: "Not signed in." }));

  // The account page, and what it asks the login site.
  router.get("/start", (req, res) => res.type("html").send(req.query.page === "desktops" ? NO_DESKTOPS : page()));
  router.get("/dev/account.js", (_req, res) => res.type("js").send(script()));
  router.get("/dev/account.css", (_req, res) => res.type("css").send(styles()));
  for (const weight of [400, 500, 600])
    router.get(`/dev/poppins-${weight}.ttf`, (_req, res) => res.sendFile(asset(`fonts/Poppins-${weight}.ttf`)));
  router.post("/dev/signup-challenge", (_req, res) => res.json({ enabled: false }));
  router.post(["/dev/login", "/dev/register"], (req, res) => {
    const name = req.body?.name;
    if (typeof name !== "string" || !/^\w{3,32}$/.test(name)) return res.status(400).json({ error: "Use 3 to 32 letters, numbers or _." });
    remember(res, name, false).json({ session: "dev" });
  });
  router.post("/dev/logout", (_req, res) => res.clearCookie(COOKIE, { path: "/" }).json({}));
  router.post("/dev/status", signedIn, ({ member }, res) =>
    res.json({ ...member, ...games(), admin: false, premium: member.linked, premiumRole: member.linked, discordEnabled: true, missing: offer(member.permissions, member.linked).perks.filter((p) => !p.have && p.key !== "desktop").map((p) => p.short), upgrade: member.linked ? null : "/premium.html" }));
  router.post("/dev/discord/start", signedIn, ({ member }, res) => remember(res, member.name, true).json({ url: API + "/start" }));
  router.post("/dev/discord/unlink", signedIn, ({ member }, res) => remember(res, member.name, false).json({}));

  // What the shell asks its mirror. No sync code: sync stays off, so dev never touches real synced data.
  router.get("/enabled", (req, res) => res.json({ enabled: true, desktops: true, member: !!req.member }));
  router.get("/ads", ({ member }, res) => res.json({ showAds: !member?.permissions.noAds, member: !!member }));
  router.get("/extras", (_req, res) => res.json({}));
  router.get("/premium", ({ member }, res) =>
    res.json({ signedIn: !!member, linked: !!member?.linked, ...offer(member?.permissions ?? null, member?.linked) }));
  router.get("/me", ({ member }, res) =>
    res.json(member ? { signedIn: true, name: member.name, linked: member.linked, premium: member.linked, ...games() } : { signedIn: false }));
  router.post("/games/played", signedIn, (_req, res) => res.json({}));
  router.get("/games/favorites", signedIn, (_req, res) => res.json({ favorites }));
  router.post("/games/favorites", signedIn, ({ body }, res) => {
    for (const { game, label = "", on } of Array.isArray(body.merge) ? body.merge : [body]) {
      const known = favorites.some((f) => f.game === game);
      if (on === false) favorites = favorites.filter((f) => f.game !== game);
      else if (game && !known) favorites = [{ game, label }, ...favorites];
    }
    res.json({ favorites });
  });
  // The real playlists, in memory: they're gone when the server restarts.
  const fail = (status, message) => { throw Object.assign(new Error(message), { publicStatus: status }); };
  router.use("/music", signedIn, (req, _res, next) => {
    db.prepare("INSERT OR IGNORE INTO users(name) VALUES(?)").run(req.member.name);
    req.uid = db.prepare("SELECT id FROM users WHERE name=?").get(req.member.name).id;
    next();
  }, musicLibrary({ express, db, limit() {}, fail }), (err, _req, res, _next) => res.status(err.publicStatus || 500).json({ error: err.message }));
  router.get("/sync-code", (_req, res) => res.sendStatus(404));
  return app;
}
