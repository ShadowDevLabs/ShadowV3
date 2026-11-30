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

const BRIDGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "vendor", "rubikshead");
// Starts quic_bridge.py: warm (imports done before a join), uvloop if installed, its log off unless debugging.
const BOOT = join(dirname(fileURLToPath(import.meta.url)), "native_bridge_boot.py");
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

/** A bridge process with Python and aioquic loaded, waiting for its settings (native_bridge_boot.py). */
function launch() {
  const py = spawn(PYTHON, [BOOT], {
    env: { PATH: process.env.PATH, PYTHONUNBUFFERED: "1", ...(process.env.PYTHONPATH ? { PYTHONPATH: process.env.PYTHONPATH } : {}) },
    // Its log names the game server (derived from the join token): kept out of server logs.
    stdio: ["pipe", "pipe", process.env.SHADOW_NATIVE_DEBUG === "1" ? "inherit" : "ignore"],
  });
  // A write after the bridge exits raises EPIPE asynchronously; unhandled, that kills the server.
  py.stdin.on("error", () => {});
  py.stdout.on("error", () => {});
  py.on("error", () => {});
  return py;
}

let warm = null; // one started ahead of time; replaced after use, dropped after a while unused
let warmTimer;
const WARM_IDLE = 10 * 60_000;
function takeWarm() {
  const py = warm;
  warm = null;
  clearTimeout(warmTimer);
  if (!py || py.exitCode !== null || py.killed) return null;
  hold(py, true);
  return py;
}
const hold = (py, on) => {
  for (const handle of [py, py.stdin, py.stdout]) {
    try {
      on ? handle?.ref?.() : handle?.unref?.();
    } catch {}
  }
};
/** Starts a bridge process ahead of a join (native-joins.mjs calls this when a join is registered). */
export function prewarm() {
  if (warm || !nativeBridgeAvailable() || process.env.SHADOW_NATIVE_JOIN === "off") return;
  const py = (warm = launch());
  hold(py, false); // waiting doesn't keep Node running
  py.on("exit", () => {
    if (warm === py) warm = null;
  });
  clearTimeout(warmTimer);
  warmTimer = setTimeout(() => {
    if (warm === py) {
      warm = null;
      py.kill();
    }
  }, WARM_IDLE);
  warmTimer.unref?.();
}

/**
 * Starts one bridge. `joinScript`: the unmodified joinScript from gamejoin. `path`: the engine's
 * WebTransport path and query (it carries X-Rbx-Capabilities). Returns { send(frame), close() };
 * `onFrame(frame)` gets the bridge's frames, `onExit()` runs once when it ends.
 */
export function startNativeBridge({ joinScript, path, onFrame, onExit }) {
  running++;
  const py = takeWarm() ?? launch();
  prewarm(); // the next join's
  const settings = Buffer.from(
    JSON.stringify({
      SHADOW_BRIDGE_DIR: BRIDGE_DIR,
      SHADOW_NATIVE_DEBUG: process.env.SHADOW_NATIVE_DEBUG === "1" ? "1" : "0",
      JOIN_SCRIPT: JSON.stringify(joinScript),
      WT_PATH: path || "/wt",
      UP_DOMAIN: "roblox.com",
      UP_QDMUX: "qdmux.roblox.com",
      UP_WT_ORIGIN: "https://play.roblox.com",
      NO_9B: "1", // the engine answers its own challenge
    }),
  );
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32LE(settings.length, 0);
  py.stdin.write(Buffer.concat([head, settings]));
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

  // Frames that arrive together go to the bridge in one write (one wakeup there, not one per packet).
  let queued = [];
  const flush = () => {
    const out = queued;
    queued = [];
    if (!ended && out.length) py.stdin.write(out.length === 1 ? out[0] : Buffer.concat(out));
  };
  return {
    send(frame) {
      if (ended) return;
      const head = Buffer.allocUnsafe(4);
      head.writeUInt32LE(frame.length, 0);
      if (!queued.length) setImmediate(flush);
      queued.push(head, frame);
    },
    close() {
      try {
        py.kill();
      } catch {}
    },
  };
}
