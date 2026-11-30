// Desktop join: carries a game session to Roblox's native-client servers.
//
// Games Roblox hasn't enabled for web play can still be joined in the desktop launcher's request
// shape (public/assets/js/roblox-join.js), but the server Roblox assigns then speaks the native
// client's transport, not WebTransport: QUIC with ALPN "RbxTransport", a 0xFF00 TLS capability
// extension and a RUPP envelope on every packet. Chrome can't open that, so the relay hands those
// sessions to RubiksHead's quic_bridge.py (vendor/rubikshead/), one Python process per session.
//
// Bridge wire format, both ways on stdio, each frame prefixed by its u32 LE length:
//   page -> bridge   [0][data] datagram   [1][sid u32 LE][data] stream data (sid bit 31 = uni)
//                    [3][sid] stream FIN
//   bridge -> page   [0][data] datagram   [1][sid][data]   [2][sid][uni u8] new server stream
//                    [3][sid] FIN   [4] ready   [5] failed
import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "vendor", "rubikshead", "quic_bridge.py");
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MAX_FRAME = 16 * 1024 * 1024;

let available; // checked once: Python with aioquic
export function nativeBridgeAvailable() {
  if (available === undefined) {
    const r = spawnSync(PYTHON, ["-c", "import aioquic"], { stdio: "ignore", timeout: 10_000 });
    available = r.status === 0;
    if (!available) console.warn(`[native-bridge] off: needs ${PYTHON} with aioquic (pip install aioquic)`);
  }
  return available;
}

let running = 0;
export const nativeSessions = () => running;

/**
 * Starts one bridge. `joinScript`: the unmodified joinScript from gamejoin. `path`: the engine's
 * WebTransport path and query (it carries X-Rbx-Capabilities). Returns { send(frame), close() };
 * `onFrame(frame)` gets the bridge's frames, `onExit()` runs once when it ends.
 */
export function startNativeBridge({ joinScript, path, onFrame, onExit }) {
  running++;
  const debug = process.env.SHADOW_NATIVE_DEBUG === "1";
  const py = spawn(PYTHON, [SCRIPT], {
    env: {
      PATH: process.env.PATH,
      PYTHONUNBUFFERED: "1",
      JOIN_SCRIPT: JSON.stringify(joinScript),
      WT_PATH: path || "/wt",
      UP_DOMAIN: "roblox.com",
      UP_QDMUX: "qdmux.roblox.com",
      UP_WT_ORIGIN: "https://play.roblox.com",
      NO_9B: "1", // the engine answers its own challenge
    },
    // Its log names the game server (derived from the join token): kept out of server logs.
    stdio: ["pipe", "pipe", debug ? "inherit" : "ignore"],
  });
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    running--;
    onExit();
  };
  py.on("error", end);
  py.on("exit", end);
  // A write after the bridge exits raises EPIPE asynchronously; unhandled, that kills the server.
  py.stdin.on("error", () => {});
  py.stdout.on("error", () => {});

  let pending = Buffer.alloc(0);
  py.stdout.on("data", (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 4) {
      const n = pending.readUInt32LE(0);
      if (n > MAX_FRAME) return py.kill();
      if (pending.length < 4 + n) break;
      const frame = pending.subarray(4, 4 + n);
      pending = pending.subarray(4 + n);
      if (frame.length) onFrame(frame);
    }
  });

  return {
    send(frame) {
      if (ended) return;
      const head = Buffer.allocUnsafe(4);
      head.writeUInt32LE(frame.length, 0);
      py.stdin.write(Buffer.concat([head, frame]));
    },
    close() {
      try {
        py.kill();
      } catch {}
    },
  };
}
