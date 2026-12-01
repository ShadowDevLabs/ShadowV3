#!/usr/bin/env bash
# Started with sh (dash)? Re-run under bash.
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
# SERVER B (new box, runs Shadow). Starts the game-assets mirror: games already pulled are served
# straight from public/books/files; anything missing is streamed from server A and saved, and a
# slow background crawl pulls the rest of the library over time. Run from the Shadow folder:
#   sudo bash scripts/game-assets/server-b.sh <server A IP>
set -euo pipefail
A="${1:-${SERVER_A:-}}"
[ -n "$A" ] || { echo "Usage: sudo bash scripts/game-assets/server-b.sh <server A IP>"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Run as root: sudo bash scripts/game-assets/server-b.sh $A"; exit 1; }
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$REPO/scripts/game-assets-mirror.mjs" ] || { echo "Run this from the Shadow checkout"; exit 1; }
OWNER="$(stat -c %U "$REPO")"
DIR="$REPO/public/books/files"
PORT="${GAMES_PORT:-8090}"
# The service runs as the checkout's owner, so use their Node (often nvm under their home, which
# sudo's PATH and root's own Node can't stand in for).
NODE="${NODE:-}"; [ -n "$NODE" ] || NODE="$(su - "$OWNER" -c 'bash -ic "command -v node" 2>/dev/null' | tail -n1 || true)"
[ -x "$NODE" ] || NODE="$(command -v node || true)"
case "$NODE" in /root/*) NODE="" ;; esac
[ -x "$NODE" ] || { echo "Can't find a Node that $OWNER can run. Install one for $OWNER, or run: NODE=/path/to/node sudo -E bash $0 $*"; exit 1; }

# Server A has to answer before anything is set up.
code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://$A:8090/k12learning/" || true)"
[ "$code" = 200 ] || { echo "Server A ($A:8090) answered HTTP $code. Run server-a.sh there first, and open TCP 8090."; exit 1; }

install -d -o "$OWNER" -m 755 "$DIR"
cat > /etc/systemd/system/game-assets-mirror.service <<UNIT
[Unit]
Description=Shadow game-assets mirror (pulls /books/files from server A)
After=network-online.target
Wants=network-online.target
[Service]
User=$OWNER
WorkingDirectory=$REPO
ExecStart=$NODE scripts/game-assets-mirror.mjs
Environment=GAMES_UPSTREAM=http://$A:8090/
Environment=GAMES_DIR=$DIR
Environment=GAMES_PORT=$PORT
Environment=GAMES_CRAWL=${GAMES_CRAWL:-2}
Restart=always
RestartSec=3
UMask=0022
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable game-assets-mirror >/dev/null 2>&1
systemctl restart game-assets-mirror
sleep 2
systemctl is-active --quiet game-assets-mirror || { echo "The mirror didn't start:"; journalctl -u game-assets-mirror -n 20 --no-pager; exit 1; }

# Shadow sends misses to the mirror.
ENV="$REPO/.env"
touch "$ENV" && chown "$OWNER" "$ENV"
if grep -q '^GAMES_UPSTREAM=' "$ENV"; then sed -i "s#^GAMES_UPSTREAM=.*#GAMES_UPSTREAM=http://127.0.0.1:$PORT/#" "$ENV"
else echo "GAMES_UPSTREAM=http://127.0.0.1:$PORT/" >> "$ENV"; fi

echo
echo "Mirror running: $A -> $DIR"
echo "Restart Shadow so it picks up GAMES_UPSTREAM (pm2 restart <name>, as the user that runs it), then check progress with:"
echo "  curl -s 127.0.0.1:$PORT/__mirror/status"
