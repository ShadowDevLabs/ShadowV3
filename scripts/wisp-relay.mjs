// Relay-only hosts (src/server/relay-hosts.mjs): a hostname that serves only a Wisp tunnel at a
// secret path, and its own decoy blog to everyone else. No Caddy config per host and no reloads:
// a host is a relay host when its file is in SHADOW_RELAY_DIR (default /var/lib/shadow-relays), and
// both Caddy and Shadow look there. Shadow notices changes within 10 seconds.
//
//   npm run relay -- add relay.example.com [more.example.net ...]
//   npm run relay -- rotate <host>     new secret path; the old one works until prune
//   npm run relay -- prune <host>      stop answering on old paths
//   npm run relay -- redecoy <host>    a different decoy site, same path
//   npm run relay -- remove <host>
//   npm run relay -- list              hosts, wss:// URLs and what their decoy is
//   npm run relay -- urls [host ...]   comma-separated wss:// URLs, for singlefile --wisp
//
// The host still needs a certificate: approve it in the TLS registry like any mirror domain, and
// point its DNS at this server. Singlefile builds take a registered bare hostname in --wisp.
import { createHmac } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDecoy } from "../src/server/relay-decoy.mjs";
import { RELAY_DIR, listRelays, readRelay, relayHost, relayKey, relayUrl } from "../src/server/relay-hosts.mjs";

/** The registered wss:// URL for a bare hostname, or undefined. Used by scripts/singlefile.mjs. */
export const registeredRelay = (entry, dir = RELAY_DIR) => {
  const text = String(entry ?? "").trim();
  if (/^wss?:\/\//i.test(text) || /\/./.test(text)) return undefined;
  const host = relayHost(text);
  return host ? relayUrl(host, readRelay(host, dir)) : undefined;
};

const write = (host, relay, dir = RELAY_DIR) => {
  const file = join(dir, host);
  writeFileSync(file + ".tmp", JSON.stringify(relay) + "\n", { mode: 0o644 });
  renameSync(file + ".tmp", file);
};

const describe = (host, relay) => {
  const seed = createHmac("sha256", relayKey()).update(`decoy\0${host}\0${relay.decoy}`).digest();
  const site = buildDecoy(host, seed, relay.since || Date.now());
  return `"${site.siteName}" (${site.theme})`;
};

const cli = () => {
  const [command = "list", ...names] = process.argv.slice(2);
  const hosts = names.map((n) => relayHost(n) ?? fail(`"${n}" isn't a hostname`));
  const known = (h) => readRelay(h) ?? fail(`${h} isn't a relay host (npm run relay -- add ${h})`);
  const need = () => hosts.length || fail(`usage: npm run relay -- ${command} <host> [host ...]`);
  relayKey();

  switch (command) {
    case "add":
      need();
      try {
        mkdirSync(RELAY_DIR, { recursive: true, mode: 0o755 });
      } catch (err) {
        if (err.code === "EACCES") fail(`can't create ${RELAY_DIR}. Once: sudo install -d -o "$USER" -m 755 ${RELAY_DIR}`);
        throw err;
      }
      for (const h of hosts) {
        if (readRelay(h)) console.log(`${h} is already a relay host`);
        else write(h, { path: 0, decoy: 0, since: Date.now(), retired: [] });
      }
      break;
    case "rotate":
      need();
      for (const h of hosts) {
        const r = known(h);
        write(h, { ...r, retired: [...r.retired, r.path], path: Math.max(r.path, ...r.retired) + 1 });
        console.warn(`${h}: new path. The old one keeps working until "npm run relay -- prune ${h}"; single-file builds made with it stop connecting after that.`);
      }
      break;
    case "prune":
      need();
      for (const h of hosts) write(h, { ...known(h), retired: [] });
      break;
    case "redecoy":
      need();
      for (const h of hosts) {
        const r = known(h);
        write(h, { ...r, decoy: r.decoy + 1, since: Date.now() });
      }
      break;
    case "remove":
      need();
      for (const h of hosts) {
        known(h);
        rmSync(join(RELAY_DIR, h), { force: true });
        console.log(`${h} removed`);
      }
      return;
    case "urls":
      console.log((hosts.length ? hosts : listRelays()).map((h) => relayUrl(h, known(h))).join(","));
      return;
    case "list": {
      const all = listRelays();
      if (!all.length) return console.log("No relay hosts. Add one: npm run relay -- add relay.example.com");
      for (const h of all) {
        const r = readRelay(h);
        console.log(`${relayUrl(h, r)}  decoy ${describe(h, r)}${r.retired.length ? `  +${r.retired.length} old path (prune to drop)` : ""}`);
      }
      return;
    }
    default:
      fail(`unknown command "${command}" (add, rotate, prune, redecoy, remove, list, urls)`);
  }
  for (const h of hosts) {
    const r = readRelay(h);
    if (r) console.log(`${relayUrl(h, r)}  decoy ${describe(h, r)}`);
  }
};

function fail(message) {
  console.error(`relay: ${message}`);
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    cli();
  } catch (err) {
    fail(err.code === "EACCES" ? `${err.message} (the folder should belong to the user running this)` : err.message);
  }
}
