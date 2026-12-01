#!/usr/bin/env bash
# Started with sh (dash)? Re-run under bash.
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
# SERVER A (old box, has the games). Serves the game folder over plain HTTP on port 8090 so
# server B's mirror can pull it by IP. Finds the folder itself (the one holding k12learning/);
# override with ROOT=/path. Run as root:  bash server-a.sh
set -euo pipefail
PORT="${PORT:-8090}"
[ "$(id -u)" = 0 ] || { echo "Run as root: sudo bash server-a.sh"; exit 1; }

if [ -z "${ROOT:-}" ]; then
  ROOT="$(find /var/www /srv /opt /home /root -maxdepth 6 -type d -name k12learning 2>/dev/null | head -n1 | xargs -r dirname)"
  [ -n "$ROOT" ] || { echo "Couldn't find the games (a folder with k12learning/ in it). Run with ROOT=/path/to/games"; exit 1; }
fi
[ -d "$ROOT" ] || { echo "No folder at $ROOT"; exit 1; }
ROOT="$(cd "$ROOT" && pwd)"
echo "Games folder: $ROOT"

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq && apt-get install -y -qq curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y -qq nodejs
fi

mkdir -p /opt/shadow-games
cat > /opt/shadow-games/static-server.mjs <<'SHADOW_GAMES_SERVER'
// Server A (old box): serves the game files over plain HTTP by IP so server B's mirror
// (scripts/game-assets-mirror.mjs) can pull them. Folders without an index.html get a listing,
// which the mirror's crawl follows to find every file. No dependencies.
// Optional TOKEN: when set, only requests carrying it (x-games-token) are served.
//   ROOT=/var/www/3kh0 PORT=8090 node static-server.mjs
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";

const ROOT = normalize(process.env.ROOT || "/srv/shadow-games");
const PORT = Number(process.env.PORT || 8090);
const TOKEN = Buffer.from(process.env.TOKEN || "");

const TYPES = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp4": "video/mp4", ".webm": "video/webm",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml", ".swf": "application/x-shockwave-flash", ".data": "application/octet-stream", ".unityweb": "application/octet-stream",
};

const authorized = (req) => {
  const got = Buffer.from(String(req.headers["x-games-token"] || ""));
  return TOKEN.length === 0 || (got.length === TOKEN.length && timingSafeEqual(got, TOKEN));
};

createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
  if (!authorized(req)) return res.writeHead(403).end();
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    return res.writeHead(400).end();
  }
  let file = normalize(join(ROOT, path));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) return res.writeHead(400).end();
  let info;
  try {
    info = await stat(file);
  } catch {
    return res.writeHead(404).end();
  }
  if (info.isDirectory()) {
    if (!path.endsWith("/")) return res.writeHead(301, { Location: encodeURI(path) + "/" }).end();
    try {
      info = await stat((file = join(file, "index.html")));
    } catch {
      // No index.html: list the folder (what the mirror's crawl reads).
      const entries = await readdir(join(ROOT, path), { withFileTypes: true }).catch(() => null);
      if (!entries) return res.writeHead(404).end();
      const esc = (t) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const links = entries
        .filter((e) => !e.name.startsWith("."))
        .map((e) => { const name = e.name + (e.isDirectory() ? "/" : ""); return `<a href="${esc(encodeURIComponent(e.name) + (e.isDirectory() ? "/" : ""))}">${esc(name)}</a>`; })
        .join("\n");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Access-Control-Allow-Origin": "*" });
      return res.end(req.method === "HEAD" ? undefined : `<!doctype html><pre>\n${links}\n</pre>`);
    }
  }
  const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const headers = {
    "Content-Type": TYPES[extname(file).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "public, max-age=86400",
    "Last-Modified": info.mtime.toUTCString(),
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    ETag: etag,
  };
  if (req.headers["if-none-match"] === etag) return res.writeHead(304, headers).end();
  let start = 0, end = info.size - 1, status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (range && info.size > 0) {
    if (range[1] === "") start = Math.max(0, info.size - Number(range[2]));
    else {
      start = Number(range[1]);
      if (range[2] !== "") end = Math.min(end, Number(range[2]));
    }
    if (start > end || start >= info.size) return res.writeHead(416, { "Content-Range": `bytes */${info.size}` }).end();
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
  }
  headers["Content-Length"] = info.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD" || info.size === 0) return res.end();
  const stream = createReadStream(file, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}).listen(PORT, "0.0.0.0", () => console.log(`games: serving ${ROOT} on :${PORT}`));
SHADOW_GAMES_SERVER

cat > /etc/systemd/system/shadow-games.service <<UNIT
[Unit]
Description=Shadow game files for server B's mirror
After=network-online.target
[Service]
Environment=ROOT=$ROOT PORT=$PORT TOKEN=${TOKEN:-}
ExecStart=$(command -v node) /opt/shadow-games/static-server.mjs
User=$(stat -c %U "$ROOT")
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable shadow-games >/dev/null 2>&1
systemctl restart shadow-games
if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow "$PORT"/tcp >/dev/null; fi

sleep 1
IP="$(curl -4fsS https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/k12learning/" || true)"
echo
echo "Server A serving games on :$PORT (check: HTTP $code)."
echo "On server B, from the Shadow folder, run:"
echo
echo "  sudo bash scripts/game-assets/server-b.sh $IP"
