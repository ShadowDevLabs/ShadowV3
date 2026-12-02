#!/usr/bin/env bash
# Run on the home machine (Linux, already on Tailscale) whose residential IP Roblox/HUMAN should see.
# Starts a SOCKS5 proxy listening ONLY on this machine's Tailscale IP, with a password. Nothing about
# its Tailscale setup changes: it's not an exit node, and other devices (your laptop) are unaffected.
#
#   sudo bash home-socks.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo -E bash "$0" "$@"
PORT="${SOCKS_PORT:-1080}"
CONF=/etc/shadow-socks.env

command -v tailscale >/dev/null || { echo "Tailscale isn't installed here."; exit 1; }
TSIP="$(tailscale ip -4 | head -1)"
[ -n "$TSIP" ] || { echo "No Tailscale IPv4 address. Is Tailscale up?"; exit 1; }

if ! command -v microsocks >/dev/null; then
  echo "== installing microsocks"
  if command -v apt-get >/dev/null && apt-get install -y microsocks >/dev/null 2>&1; then :;
  else
    command -v cc >/dev/null || { command -v apt-get >/dev/null && apt-get install -y build-essential git >/dev/null; }
    tmp="$(mktemp -d)"
    git clone -q https://github.com/rofl0r/microsocks "$tmp/microsocks"
    make -s -C "$tmp/microsocks"
    install -m 755 "$tmp/microsocks/microsocks" /usr/local/bin/microsocks
    rm -rf "$tmp"
  fi
fi
BIN="$(command -v microsocks)"

# Keep the password across re-runs.
if [ -f "$CONF" ]; then . "$CONF"; fi
SOCKS_USER="${SOCKS_USER:-shadow}"
SOCKS_PASS="${SOCKS_PASS:-$(head -c 18 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | cut -c1-20)}"
umask 077
printf 'SOCKS_USER=%s\nSOCKS_PASS=%s\n' "$SOCKS_USER" "$SOCKS_PASS" >"$CONF"

echo "== installing the shadow-socks service on $TSIP:$PORT"
cat >/etc/systemd/system/shadow-socks.service <<UNIT
[Unit]
Description=SOCKS5 exit for Shadow (Tailscale only)
After=tailscaled.service network-online.target
Wants=tailscaled.service

[Service]
EnvironmentFile=$CONF
# The Tailscale IP can come up after boot: retry until it binds.
ExecStart=$BIN -i $TSIP -p $PORT -u \${SOCKS_USER} -P \${SOCKS_PASS}
Restart=always
RestartSec=5
DynamicUser=yes
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now shadow-socks >/dev/null
systemctl restart shadow-socks
sleep 1
systemctl is-active --quiet shadow-socks || { journalctl -u shadow-socks -n 20 --no-pager; exit 1; }

cat <<MSG

Running. Only devices on your tailnet can reach it, and they need the password.
Public IP it exits from: $(curl -fsS --max-time 5 https://api.ipify.org || echo unknown)

On the Shadow machine, run:
  EGRESS_URL='socks5://$SOCKS_USER:$SOCKS_PASS@$TSIP:$PORT' TS_AUTHKEY=tskey-auth-... bash scripts/egress/shadow-egress.sh
MSG
