// What STomp opens pages' WebTransport sessions with (documents and workers alike): stomp-h3, QUIC in
// the browser over a Wisp UDP stream, so Shadow's server sees only ciphertext.
//
// A game's session gets a WebSocket of its own (game-line.js) and a thread of its own, which is this
// same module started as a worker. STomp would run it in its transport worker, which also decrypts and
// unpacks every download: while a map loads, that thread is busy for up to half a second at a time, and
// so long the other players stood still. Where either can't be had: STomp's way.
//
// A desktop-joined Roblox game (roblox-join.js) whose gateway can't be reached that way goes to the
// server's native bridge instead, if it has one (src/server/native-relay.mjs).
// Served by src/server/stomp.mjs, which fills in the "shadow:" imports.
import init, { connect_webtransport as connectDirect } from "shadow:h3Client";
import { desktopSession, wispServer } from "shadow:transport";
import { openLine } from "./game-line.js";
import { serveSession } from "./game-session.js";
import { RelaySession } from "./relay-session.js";

const WASM = "shadow:h3Wasm";
const THREAD = "game";
const THREAD_TIMEOUT = 40_000; // longer than any connection attempt in it takes
export * from "shadow:h3Client";
const start = () => init({ module_or_path: new URL(WASM, import.meta.url) });
export default start;

/** A session, over a line of its own if `wisp` gives one, else over `shared()`; `game`: see desktopSession. */
async function connect(url, options, { wisp, game, shared }) {
  const { hostname, port } = new URL(url);
  const line = (wisp && (await openLine(wisp, hostname, Number(port) || 443).catch(() => null))) || shared?.();
  if (!line) throw new Error("no line");
  try {
    const session = await connectDirect(url, line.readable, line.writable, options);
    if (game) console.info("[desktop join] connected straight to the game server");
    return session;
  } catch (error) {
    if (game) console.warn(`[desktop join] no direct connection (${error?.message ?? error})${game.relay ? "; trying the server's bridge" : ""}`);
    if (!game?.relay) throw error;
    const session = await RelaySession.open(game.relay, { url, joinScript: game.joinScript });
    console.info("[desktop join] connected through the server's bridge");
    return session;
  }
}

/** The session in a thread of its own; null if that can't be had, rejects if the game server can't. */
function connectInThread(url, options, { wisp, game }) {
  return new Promise((resolve, reject) => {
    const thread = new Worker(import.meta.url, { type: "module", name: THREAD });
    const over = (settle, value) => {
      clearTimeout(timer);
      thread.terminate();
      settle(value);
    };
    const timer = setTimeout(over, THREAD_TIMEOUT, resolve, null);
    thread.onerror = () => over(resolve, null);
    thread.onmessage = ({ data }) => {
      if (data.error === "no line") return over(resolve, null);
      if (data.error) return over(reject, new Error(data.error));
      clearTimeout(timer);
      resolve({
        ...data,
        // STomp's worker hands the page's port over here (src/server/stomp.mjs); the thread ends with the session.
        serve: (port) => thread.postMessage({ port }, [port]),
        close: () => thread.terminate(),
      });
    };
    thread.postMessage({ url, options, wisp, game });
  });
}

export async function connect_webtransport(url, readable, writable, options) {
  const how = { wisp: wispServer(), game: desktopSession(url) };
  const unused = () => {
    readable.cancel().catch(() => {});
    writable.abort().catch(() => {});
  };
  if (how.wisp && globalThis.gameThreads) {
    const session = await connectInThread(url, options, how).catch((error) => {
      unused();
      throw error;
    });
    if (session) return unused(), session;
  }
  return connect(url, options, { ...how, shared: () => ({ readable, writable }) });
}

// The thread's side.
if (globalThis.name === THREAD && typeof importScripts === "function") {
  let session;
  onmessage = async ({ data }) => {
    if (data.port) {
      serveSession(session, data.port);
      const end = () => setTimeout(close, 1000); // its goodbye goes out first
      return void session.closed().then(end, end);
    }
    try {
      await start();
      session = await connect(data.url, data.options, data);
      postMessage({ protocol: session.protocol, max_datagram_size: session.max_datagram_size });
    } catch (error) {
      postMessage({ error: String(error?.message ?? error) });
    }
  };
}
