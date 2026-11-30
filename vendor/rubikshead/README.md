# quic_bridge.py — from RubiksHead WebPort

`quic_bridge.py` is copied unchanged from [Rubiks-Head/RobloxWebport](https://github.com/Rubiks-Head/RobloxWebport)
(`server/quic_bridge.py`, commit `5006034f65a1162f60693345ec11e46d6e64b395`), under the license in
`LICENSE` next to it. Thanks to the RubiksHead contributors: the native-join wire format (RUPP,
the `0xFF00` capability extension, the qdmux name) is their work.

Shadow runs it as one subprocess per game session (src/server/native-bridge.mjs) for "desktop
join", for games Roblox hasn't enabled for web play. It needs Python 3 with `aioquic`:

    pip install aioquic uvloop    # uvloop is optional: a faster event loop, less lag

Shadow starts it through `src/server/native_bridge_boot.py`, which leaves `quic_bridge.py`
unmodified: it keeps one process started ahead of each join, uses uvloop when installed, reads
stdin on the event loop, and turns the bridge's log off unless `SHADOW_NATIVE_DEBUG=1`.

Its log output names the game server (derived from the join token), so Shadow discards it unless
`SHADOW_NATIVE_DEBUG=1` is set. Shadow never stores or logs join scripts or account cookies.
