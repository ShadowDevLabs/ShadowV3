# Debian 13 (trixie), glibc 2.41. The WebTransport/HTTP3 relay's prebuilt native addon
# (@fails-components/webtransport-transport-http3-quiche) needs glibc 2.38+; on node:18 / node:22
# (Debian 12 bookworm, glibc 2.36) it fails to load ("GLIBC_2.38 not found") and the relay is off.
FROM node:22-trixie

# Set `DEVCONTAINER` environment variable to help with orientation
ENV DEVCONTAINER=true
