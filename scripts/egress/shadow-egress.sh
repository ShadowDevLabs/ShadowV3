#!/usr/bin/env bash
# Run where Shadow runs (Codespace or server). Starts a separate, userspace Tailscale (it doesn't
# touch the machine's own networking or an existing tailscaled) that sends traffic out through the
# home exit node, and exposes it as a SOCKS5 proxy on 127.0.0.1:1055: Shadow's default egress.
#
#   TS_AUTHKEY=tskey-auth-... bash scripts/egress/shadow-egress.sh
#
# TS_AUTHKEY: admin console -> Settings -> Keys -> Generate auth key (Reusable + Ephemeral is best for
# Codespaces). Without it, the script prints a login URL instead.
set -euo pipefail
EXIT_NODE="${EXIT_NODE:-shadow-exit}"
NAME="${TS_NAME:-shadow-$(hostname | tr -cd 'a-zA-Z0-9-' | cut -c1-20)}"
DIR="${TS_DIR:-$HOME/.shadow-egress}"
SOCK="$DIR/tailscaled.sock"
PORT="${SOCKS_PORT:-1055}"
SUDO=""; [ "$(id -u)" = 0 ] || SUDO="sudo"
mkdir -p "$DIR"

if ! command -v tailscaled >/dev/null; then
  echo "== installing Tailscale"
  curl -fsSL https://tailscale.com/install.sh | $SUDO sh
fi

ts() { tailscale --socket="$SOCK" "$@"; }

if ! ts status >/dev/null 2>&1 && ! pgrep -f "tailscaled.*$SOCK" >/dev/null; then
  echo "== starting userspace tailscaled (SOCKS5 on 127.0.0.1:$PORT)"
  # --port=0: its own UDP port, so it can't clash with a system tailscaled.
  nohup tailscaled --tun=userspace-networking --socket="$SOCK" --statedir="$DIR" --port=0 \
    --socks5-server="127.0.0.1:$PORT" >"$DIR/tailscaled.log" 2>&1 &
  for _ in $(seq 1 50); do [ -S "$SOCK" ] && break; sleep 0.2; done
fi

echo "== joining the tailnet as '$NAME'"
ts up --hostname="$NAME" ${TS_AUTHKEY:+--authkey="$TS_AUTHKEY"} --accept-dns=false --reset

echo "== using '$EXIT_NODE' as the exit node"
for _ in $(seq 1 30); do ts status 2>/dev/null | grep -q "$EXIT_NODE" && break; sleep 1; done
ts set --exit-node="$EXIT_NODE" --exit-node-allow-lan-access=false

echo "== checking"
DIRECT="$(curl -fsS --max-time 8 https://ifconfig.me || echo "?")"
VIA="$(curl -fsS --max-time 15 --socks5-hostname "127.0.0.1:$PORT" https://ifconfig.me || echo "failed")"
echo "   this machine: $DIRECT"
echo "   through exit: $VIA"
if [ "$VIA" = "failed" ] || [ "$VIA" = "$DIRECT" ]; then
  echo "!! traffic isn't leaving through the exit node. Check that '$EXIT_NODE' is approved as an exit"
  echo "   node in the admin console, and see $DIR/tailscaled.log"
  exit 1
fi
cat <<MSG

Ready. Shadow (slop-test) uses socks5://127.0.0.1:$PORT by default; restart Shadow if it's running.
Roblox/HUMAN traffic now leaves from $VIA. Re-run this script after a Codespace restarts.
MSG
