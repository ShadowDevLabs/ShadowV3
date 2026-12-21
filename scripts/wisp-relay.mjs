// Relay-only hostnames: a domain that serves nothing but a Wisp relay at a secret path, and its own
// decoy site (not the shell's shadow-ops decoy) to everything else.
//
//   sudo npm run relay -- add relay.example.com [relay2.example.net ...]
//   sudo npm run relay -- rotate relay.example.com      new secret path (old one kept until prune)
//   sudo npm run relay -- prune relay.example.com       stop answering on retired paths
//   sudo npm run relay -- remove relay.example.com
//   sudo npm run relay -- redecoy relay.example.com     new decoy site, same path
//   npm run relay -- list                               hosts, wss:// URLs, decoy style
//   npm run relay -- urls [host ...]                    comma-separated wss:// URLs, for --wisp
//   sudo npm run relay -- apply                         rewrite the Caddy file and reload
//
// Caddy can't pick a lasting random value itself (its {uuid} placeholders change on every request),
// and routes POSTed to the admin API vanish on the next `caddy reload` of a Caddyfile. So this script
// picks the path, keeps it in data/relays.json (gitignored: this repo is public), writes one Caddy
// file holding every relay site block, checks it with `caddy adapt`, and reloads Caddy. The main
// Caddyfile needs one line, once, at the top level:
//
//   import /etc/caddy/shadow-relays*.caddy
//
// (A glob, so Caddy still starts before this script has ever run.)
//
// Singlefile builds take a registered hostname in place of a full URL and fill in its path:
//   npm run singlefile -- --wisp relay.example.com
//
// Settings (env):
//   SHADOW_RELAY_UPSTREAM  the Wisp server (default 127.0.0.1:6001, FinalWisp in compose.finalwisp.yaml)
//   SHADOW_RELAY_CADDY     the generated Caddy file (default /etc/caddy/shadow-relays.caddy)
//   SHADOW_RELAY_DECOYS    where decoy sites are written (default /var/www/relay-decoys)
//   SHADOW_RELAY_RELOAD    reload command (default `systemctl reload caddy`); --no-reload skips it
import { execFileSync, execSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const STATE_FILE = process.env.SHADOW_RELAY_STATE || join(root, "data", "relays.json");
const CADDY_FILE = process.env.SHADOW_RELAY_CADDY || "/etc/caddy/shadow-relays.caddy";
const DECOY_ROOT = process.env.SHADOW_RELAY_DECOYS || "/var/www/relay-decoys";
const UPSTREAM = process.env.SHADOW_RELAY_UPSTREAM || "127.0.0.1:6001";
const RELOAD = process.env.SHADOW_RELAY_RELOAD || "systemctl reload caddy";

// ---------------------------------------------------------------- state

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
export const relayHost = (text) => {
  const host = String(text ?? "").trim().toLowerCase().replace(/^wss?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  return HOST.test(host) && !/^[\d.]+$/.test(host) ? host : undefined;
};

/** 72 random bits, URL-safe: /Xy3_k9Qa-L2m/ */
export const secretPath = () => `/${randomBytes(9).toString("base64url")}/`;

export const loadState = (file = STATE_FILE) => {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state && typeof state.relays === "object" ? state : { relays: {} };
  } catch {
    return { relays: {} };
  }
};

const saveState = (state, file = STATE_FILE) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(file + ".tmp", file);
  // Run under sudo, keep the file the checkout owner's, so list/urls and singlefile can read it.
  if (process.getuid?.() === 0) {
    const { uid, gid } = statSync(root);
    for (const f of [dirname(file), file]) chownSync(f, uid, gid);
  }
};

export const relayUrl = (host, relay) => `wss://${host}${relay.path}`;

/** The registered wss:// URL for a bare hostname, or undefined. Used by scripts/singlefile.mjs. */
export const registeredRelay = (entry, state = loadState()) => {
  const host = relayHost(entry);
  if (!host || /^wss?:\/\//i.test(entry) || /\/./.test(String(entry).replace(/^wss?:\/\//i, ""))) return undefined;
  const relay = state.relays[host];
  return relay ? relayUrl(host, relay) : undefined;
};

// ---------------------------------------------------------------- decoys
// Deliberately unlike the shell decoy: small, plain sites a relay hostname could plausibly be.
// Names are invented from word lists, so no decoy points at a real organisation.

const pick = (list) => list[randomInt(list.length)];
const cap = (w) => w[0].toUpperCase() + w.slice(1);
const A = "amber quiet north copper little bright hollow silver open simple slow blue paper tidy".split(" ");
const B = "fern harbor ledger lantern meadow orchard pebble quill ridge sparrow thistle willow birch kettle".split(" ");
const KIND = "studio labs works collective press supply co".split(" ");
const PALETTES = [
  ["#f6f4ef", "#23201b", "#8a6d3b"],
  ["#0f1720", "#dfe7ef", "#5aa9e6"],
  ["#ffffff", "#1d1d1f", "#2f7d5b"],
  ["#f3f1f8", "#26213a", "#6c4fd8"],
  ["#fbf7f2", "#2b2622", "#c2552d"],
];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const page = (title, [bg, fg, accent], body, font) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
html{background:${bg};color:${fg};font:16px/1.6 ${font}}
body{max-width:40rem;margin:0 auto;padding:12vh 1.5rem 4rem}
h1{font-size:1.6rem;margin:0 0 .5rem;letter-spacing:-.01em}
a{color:${accent}}
.muted{opacity:.65;font-size:.9rem}
code{font:.9rem ui-monospace,Menlo,Consolas,monospace;background:${accent}1a;padding:.1rem .35rem;border-radius:4px}
ul{padding-left:1.1rem}
</style>
</head>
<body>
${body}
</body>
</html>
`;

const FONTS = [
  "system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
  "Georgia,Cambria,'Times New Roman',serif",
  "ui-rounded,'Trebuchet MS',system-ui,sans-serif",
];

const STYLES = {
  soon: (name, year) =>
    [
      `<h1>${esc(name)}</h1>`,
      `<p>${pick(["A new site is on its way.", "We're rebuilding this site.", "Something new is coming here soon."])}</p>`,
      `<p class="muted">${pick(["In the meantime, thanks for stopping by.", "Check back in a little while.", "Updates coming soon."])}</p>`,
      `<p class="muted">&copy; ${year} ${esc(name)}</p>`,
    ].join("\n"),
  api: (name, year) =>
    [
      `<h1>${esc(name)} API</h1>`,
      `<p>This host serves the ${esc(name)} API. There's nothing to see in a browser.</p>`,
      `<p class="muted">Version <code>${randomInt(1, 4)}.${randomInt(0, 20)}.${randomInt(0, 10)}</code> &middot; requests need a key.</p>`,
      `<p class="muted">&copy; ${year}</p>`,
    ].join("\n"),
  notes: (name, year) => {
    const months = "January February March April May June July August September October November December".split(" ");
    const topics = [
      "Notes on keeping a small garden through winter",
      "What I learned rebuilding an old bookshelf",
      "A short list of quiet places to read",
      "Sourdough, attempt number four",
      "Fixing a squeaky door hinge properly",
      "Why I still keep a paper notebook",
      "Repotting houseplants without the mess",
    ];
    const posts = [...topics].sort(() => randomInt(3) - 1).slice(0, 3);
    return [
      `<h1>${esc(name)}</h1>`,
      `<p class="muted">${pick(["Occasional notes.", "A small personal site.", "Writing, now and then."])}</p>`,
      "<ul>",
      ...posts.map((t) => `<li>${esc(t)} <span class="muted">&middot; ${pick(months)} ${year - randomInt(0, 2)}</span></li>`),
      "</ul>",
    ].join("\n");
  },
};
export const DECOY_STYLES = Object.keys(STYLES);

/** A decoy site as { file: contents }. */
export const renderDecoy = (style = pick(DECOY_STYLES)) => {
  const name = `${cap(pick(A))} ${cap(pick(B))}${style === "soon" ? " " + cap(pick(KIND)) : ""}`;
  const palette = pick(PALETTES);
  const font = pick(FONTS);
  const year = new Date().getFullYear();
  const title = style === "api" ? `${name} API` : name;
  return {
    style,
    files: {
      "index.html": page(title, palette, STYLES[style](name, year), font),
      "404.html": page("Not found", palette, `<h1>Not found</h1>\n<p class="muted">There's nothing at this address.</p>\n<p><a href="/">${esc(title)}</a></p>`, font),
      "robots.txt": "User-agent: *\nDisallow: /\n",
    },
  };
};

const writeDecoy = (host, decoy) => {
  const dir = join(DECOY_ROOT, host);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  for (const [file, text] of Object.entries(decoy.files)) writeFileSync(join(dir, file), text, { mode: 0o644 });
};

// ---------------------------------------------------------------- Caddy

/**
 * One site block per relay host. A WebSocket upgrade (HTTP/1.1 Upgrade, or HTTP/2 extended CONNECT)
 * on the secret path, or on a retired path not yet pruned, goes to the Wisp server with the path
 * stripped. Everything else, the secret path without an upgrade included, gets the decoy.
 */
export const renderCaddy = (state, { upstream = UPSTREAM, decoyRoot = DECOY_ROOT } = {}) => {
  const blocks = Object.entries(state.relays)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([host, relay]) => {
      const paths = [relay.path, ...(relay.retired ?? []).map((r) => r.path)];
      const routes = paths.flatMap((p, i) =>
        [
          ["ws", `header_regexp Upgrade (?i)^websocket$`],
          ["h2", `method CONNECT`],
        ].map(([kind, test]) =>
          [
            `\t@relay_${kind}_${i} {`,
            `\t\tpath ${p}*`,
            `\t\t${test}`,
            `\t}`,
            `\thandle @relay_${kind}_${i} {`,
            `\t\turi strip_prefix ${p.slice(0, -1)}`,
            `\t\treverse_proxy ${upstream} {`,
            // Same as shadow_routes in the caddyfiles repo: one clean client IP for FinalWisp's
            // --trusted-proxy, overwriting anything the client sent. Written out, not imported,
            // so this file still adapts on its own.
            `\t\t\theader_up X-Real-IP {client_ip}`,
            `\t\t\theader_up X-Forwarded-For {client_ip}`,
            `\t\t}`,
            `\t}`,
          ].join("\n"),
        ),
      );
      return [
        `${host} {`,
        `\theader -Server`,
        ...routes,
        `\thandle {`,
        `\t\troot * ${join(decoyRoot, host)}`,
        `\t\ttry_files {path} {path}/index.html`,
        `\t\tfile_server`,
        `\t}`,
        `\thandle_errors 404 {`,
        `\t\troot * ${join(decoyRoot, host)}`,
        `\t\trewrite * /404.html`,
        `\t\tfile_server`,
        `\t}`,
        `}`,
      ].join("\n");
    });
  return [
    "# Generated by scripts/wisp-relay.mjs (npm run relay). Don't edit by hand: changes are overwritten.",
    "# Relay-only hosts: Wisp at a secret path, a decoy site for everything else.",
    "",
    ...blocks.map((b) => b + "\n"),
  ].join("\n");
};

const apply = (state, { reload = true } = {}) => {
  const text = renderCaddy(state);
  const tmp = CADDY_FILE + ".new";
  mkdirSync(dirname(CADDY_FILE), { recursive: true });
  writeFileSync(tmp, text, { mode: 0o644 });
  let caddy = true;
  try {
    execFileSync("caddy", ["adapt", "--config", tmp, "--adapter", "caddyfile"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (err) {
    if (err.code === "ENOENT") caddy = false;
    else {
      rmSync(tmp, { force: true });
      throw new Error(`Caddy refused the generated config, nothing changed:\n${err.stderr?.toString() ?? err.message}`);
    }
  }
  if (!caddy) console.warn("caddy isn't on PATH, so the generated file wasn't checked before use.");
  renameSync(tmp, CADDY_FILE);
  if (!reload) return console.log(`Wrote ${CADDY_FILE} (not reloaded).`);
  execSync(RELOAD, { stdio: "inherit" });
  console.log(`Wrote ${CADDY_FILE} and reloaded Caddy.`);
};

// ---------------------------------------------------------------- CLI

const cli = () => {
  const [command = "list", ...rest] = process.argv.slice(2);
  const reload = !rest.includes("--no-reload");
  const names = rest.filter((a) => !a.startsWith("--"));
  const hosts = names.map((n) => relayHost(n) ?? fail(`"${n}" isn't a hostname`));
  const state = loadState();
  const known = (h) => state.relays[h] ?? fail(`${h} isn't a relay host (npm run relay -- add ${h})`);
  const needHosts = () => hosts.length || fail(`usage: npm run relay -- ${command} <host> [host ...]`);
  const now = new Date().toISOString();

  switch (command) {
    case "add": {
      needHosts();
      for (const h of hosts) {
        if (state.relays[h]) {
          console.log(`${h} is already a relay host (${relayUrl(h, state.relays[h])})`);
          continue;
        }
        const decoy = renderDecoy();
        writeDecoy(h, decoy);
        state.relays[h] = { path: secretPath(), decoy: decoy.style, created: now };
      }
      break;
    }
    case "rotate":
      needHosts();
      for (const h of hosts) {
        const r = known(h);
        r.retired = [...(r.retired ?? []), { path: r.path, retired: now }];
        r.path = secretPath();
        console.warn(`${h}: new path. The old one keeps working until "npm run relay -- prune ${h}"; single-file builds made with it stop connecting after that.`);
      }
      break;
    case "prune":
      needHosts();
      for (const h of hosts) delete known(h).retired;
      break;
    case "redecoy":
      needHosts();
      for (const h of hosts) {
        known(h);
        const decoy = renderDecoy();
        writeDecoy(h, decoy);
        state.relays[h].decoy = decoy.style;
      }
      break;
    case "remove":
      needHosts();
      for (const h of hosts) {
        known(h);
        delete state.relays[h];
        rmSync(join(DECOY_ROOT, h), { recursive: true, force: true });
      }
      break;
    case "apply":
      break;
    case "urls":
      console.log((hosts.length ? hosts : Object.keys(state.relays)).map((h) => relayUrl(h, known(h))).join(","));
      return;
    case "list": {
      const entries = Object.entries(state.relays);
      if (!entries.length) return console.log("No relay hosts. Add one: sudo npm run relay -- add relay.example.com");
      for (const [h, r] of entries)
        console.log(`${relayUrl(h, r)}  decoy: ${r.decoy}${r.retired?.length ? `  (+${r.retired.length} retired path, prune to drop)` : ""}`);
      return;
    }
    default:
      fail(`unknown command "${command}" (add, rotate, prune, redecoy, remove, apply, list, urls)`);
  }
  saveState(state);
  apply(state, { reload });
  for (const h of hosts) if (state.relays[h]) console.log(relayUrl(h, state.relays[h]));
};

function fail(message) {
  console.error(`relay: ${message}`);
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    cli();
  } catch (err) {
    fail(err.code === "EACCES" ? `${err.message}\nRun it with sudo (it writes ${CADDY_FILE} and ${DECOY_ROOT}).` : err.message);
  }
}
