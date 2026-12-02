#!/usr/bin/env bash
# Run where Shadow runs (Codespace or server), from the repo root. Starts a separate, userspace
# Tailscale (no changes to this machine's networking or to an existing tailscaled; no exit node)
# whose SOCKS5 server on 127.0.0.1:1055 reaches the home box's proxy, and points Shadow's egress
# at it in .env.
#
#   EGRESS_URL='socks5://shadow:PASS@100.x.y.z:1080' TS_AUTHKEY=tskey-auth-... bash scripts/egress/shadow-egress.sh
#
# EGRESS_URL: printed by home-socks.sh. TS_AUTHKEY: admin console -> Settings -> Keys -> Generate
# auth key (Reusable + Ephemeral suits Codespaces). Without it, it prints a login URL instead.
set -euo pipefail
: "${EGRESS_URL:?set EGRESS_URL to the socks5:// URL home-socks.sh printed}"
NAME="${TS_NAME:-shadow-$(hostname | tr -cd 'a-zA-Z0-9-' | cut -c1-20)}"
DIR="${TS_DIR:-$HOME/.shadow-egress}"
SOCK="$DIR/tailscaled.sock"
PORT="${TS_SOCKS_PORT:-1055}"
SUDO=""; [ "$(id -u)" = 0 ] || SUDO="sudo"
mkdir -p "$DIR"

if ! command -v tailscaled >/dev/null; then
  echo "== installing Tailscale"
  curl -fsSL https://tailscale.com/install.sh | $SUDO sh
fi
ts() { tailscale --socket="$SOCK" "$@"; }

if ! pgrep -f "tailscaled.*$SOCK" >/dev/null; then
  echo "== starting userspace tailscaled (SOCKS5 on 127.0.0.1:$PORT)"
  # --port=0: its own UDP port, so it can't clash with a system tailscaled.
  nohup tailscaled --tun=userspace-networking --socket="$SOCK" --statedir="$DIR" --port=0 \
    --socks5-server="127.0.0.1:$PORT" >"$DIR/tailscaled.log" 2>&1 &
  for _ in $(seq 1 50); do [ -S "$SOCK" ] && break; sleep 0.2; done
fi

echo "== joining the tailnet as '$NAME'"
ts up --hostname="$NAME" ${TS_AUTHKEY:+--authkey="$TS_AUTHKEY"} --accept-dns=false --reset

echo "== writing .env"
touch .env
grep -v '^SHADOW_EGRESS_\(PROXY\|VIA\)=' .env >.env.tmp || true
printf 'SHADOW_EGRESS_PROXY=%s\nSHADOW_EGRESS_VIA=socks5://127.0.0.1:%s\n' "$EGRESS_URL" "$PORT" >>.env.tmp
mv .env.tmp .env
chmod 600 .env

echo "== checking"
DIRECT="$(curl -fsS --max-time 8 https://api.ipify.org || echo "?")"
VIA="$(node scripts/egress/check.mjs 2>&1 || true)"
echo "   this machine:   $DIRECT"
echo "   Roblox will see: $VIA"
if ! [[ "$VIA" =~ ^[0-9a-f.:]+$ ]] || [ "$VIA" = "$DIRECT" ]; then
  echo "!! couldn't get out through the home box. Is shadow-socks running there, and does your"
  echo "   tailnet policy let this machine reach it on that port? Log: $DIR/tailscaled.log"
  exit 1
fi
echo
echo "Ready. Restart Shadow. Re-run this script after the Codespace restarts."
