#!/usr/bin/env bash
# Run on the home machine (Linux) whose residential IP Roblox/HUMAN should see.
# Makes it a Tailscale exit node. No port forwarding needed: Tailscale connects out.
#
#   curl -fsSL <raw url>/scripts/egress/home-exit.sh | sudo bash
#   (or: sudo bash home-exit.sh)
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo -E bash "$0" "$@"
NAME="${EXIT_NAME:-shadow-exit}"

if ! command -v tailscale >/dev/null; then
  echo "== installing Tailscale"
  curl -fsSL https://tailscale.com/install.sh | sh
fi

echo "== enabling IP forwarding (needed for an exit node)"
cat >/etc/sysctl.d/99-tailscale-exit.conf <<CONF
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
CONF
sysctl -p /etc/sysctl.d/99-tailscale-exit.conf >/dev/null

systemctl enable --now tailscaled >/dev/null 2>&1 || true

echo "== joining the tailnet as '$NAME' and offering it as an exit node"
# Log in in the browser if this prints a URL.
tailscale up --advertise-exit-node --hostname="$NAME" --ssh=false

cat <<MSG

Done. Two things in the Tailscale admin console (https://login.tailscale.com/admin/machines):
  1. On '$NAME': ... menu -> Edit route settings -> tick "Use as exit node".
  2. Same menu -> Disable key expiry (or it drops off the tailnet in 180 days).

This machine's public IP (what Roblox will see): $(curl -fsS --max-time 5 https://ifconfig.me || echo "unknown")
MSG
