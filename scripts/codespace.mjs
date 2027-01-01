// npm run codespace -- NAME PASSWORD
// Shadow with real accounts in a GitHub Codespace, and NAME as an administrator without linking Discord.
//
// Accounts need two HTTPS hostnames (Shadow and the login site), so each gets a forwarded port. Codespaces
// rewrites Host and Origin to localhost on the way in; the small proxies here put the real ones back.
// Codespaces only: it makes an administrator, in a database of its own (data/codespace/), and the Discord
// credentials are placeholders.
import { argon2Sync, createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import http from "node:http";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

const die = (message) => {
  console.error("[codespace] " + message);
  process.exit(1);
};
const { CODESPACES, CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain = "app.github.dev" } = process.env;
if (CODESPACES !== "true" || !CODESPACE_NAME) die("This only runs inside a GitHub Codespace.");
if (!argon2Sync) die(`Accounts need Node 24.7+ (this is ${process.version}).`);
const [name = "", password = ""] = process.argv.slice(2);
if (!/^[a-z0-9_]{3,32}$/i.test(name) || [...password].length < 8)
  die("Usage: npm run codespace -- NAME PASSWORD (name: 3 to 32 letters, numbers or _; password: 8+ characters)");

const APP = 9090, LOGIN = 9001, SITE = 9002, REGISTRY = 5555;
const hostOf = (port) => `${CODESPACE_NAME}-${port}.${domain}`;
const site = "https://" + hostOf(SITE), login = "https://" + hostOf(LOGIN);
const root = fileURLToPath(new URL("..", import.meta.url));
const dbPath = root + "data/codespace/shadow.sqlite";
const user = name.toLowerCase();
const adminId = "codespace-" + user; // stands in for a linked Discord ID
mkdirSync(root + "data/codespace", { recursive: true });

const app = spawn(process.execPath, ["dev.js", String(APP)], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    SHADOW_DEV_ACCOUNTS: "off", // the real account service, not the dummy one dev mode uses
    SHADOW_ACCOUNT_ORIGIN: login,
    SHADOW_ACCOUNT_DB: dbPath,
    SHADOW_ADMIN_DISCORD_IDS: adminId,
    // Administrators only count when Discord is configured.
    DISCORD_CLIENT_ID: "codespace",
    DISCORD_CLIENT_SECRET: "codespace",
    DISCORD_BOT_TOKEN: "codespace",
    SHADOW_INVIDIOUS: process.env.SHADOW_INVIDIOUS ?? "off",
  },
});
app.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));

// The domain registry accounts ask about mirrors: this codespace's Shadow port only.
http.createServer((req, res) => {
  const asked = new URL(req.url, "http://localhost").searchParams.get("domain");
  res.writeHead(asked === hostOf(SITE) ? 200 : 403).end();
}).listen(REGISTRY, "127.0.0.1");

/** The request's headers as the browser sent them. */
function restore(req, port) {
  const headers = { ...req.headers, host: hostOf(port) };
  // The one cross-origin request: Shadow checking that the login site is up.
  const probe = port === LOGIN && req.url === "/available";
  if (headers.origin) headers.origin = probe ? site : "https://" + hostOf(port);
  if (probe) delete headers.referer;
  return headers;
}
function front(port) {
  const server = http.createServer((req, res) => {
    const upstream = http.request({ host: "127.0.0.1", port: APP, method: req.method, path: req.url, headers: restore(req, port) }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end("Shadow is still starting. Reload in a moment.")));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on("upgrade", (req, socket, head) => {
    const upstream = connect(APP, "127.0.0.1", () => {
      const lines = Object.entries(restore(req, port)).map(([key, value]) => `${key}: ${value}`);
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  server.listen(port, "127.0.0.1");
}
front(LOGIN);
front(SITE);

// Once Shadow is up (so its tables exist), make or update the administrator.
for (let tries = 0; ; tries++) {
  const up = await fetch(`http://127.0.0.1:${LOGIN}/available`).then((r) => r.ok, () => false);
  if (up) break;
  if (tries > 240) die("Shadow didn't start.");
  await new Promise((r) => setTimeout(r, 500));
}
const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout=5000");
const salt = randomBytes(16);
// As passwordHash in src/server/accounts/index.mjs.
const hash = argon2Sync("argon2id", { message: password, nonce: salt, memory: 65536, passes: 3, parallelism: 1, tagLength: 32 });
// checked: far in the future, so the placeholder Discord ID is never looked up.
db.prepare(`INSERT INTO users(name,salt,hash,created,seen,discord,checked) VALUES(?,?,?,?,?,?,?)
  ON CONFLICT(name) DO UPDATE SET salt=excluded.salt, hash=excluded.hash, discord=excluded.discord, checked=excluded.checked`)
  .run(user, salt, hash, Date.now(), Date.now(), adminId, 4102444800000);
db.close();
console.log(`\n[codespace] ${user} is an administrator.
  Port ${LOGIN} (the login site) must be public. Leave ${SITE} private.
  1. Open once:  ${login}
  2. Shadow:     ${site}
  Sign in at shadow://login, then open shadow://admin.\n`);
