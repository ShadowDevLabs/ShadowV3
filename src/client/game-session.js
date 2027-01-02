// Serves a page's WebTransport session on its port: STomp's serveSession (src/transport/webTransportHost.ts
// at the commit in vendor/stomp/SOURCE.txt, GPL-3.0), unchanged but for its types, so that it can run
// in the game's own thread (stomp-h3.js). The page's half is in STomp's inject scripts: take this over
// again when vendor/stomp/ is updated.
/** the most a stream's chunk carries to the page */
const CHUNK = 64 * 1024;
/**
 * What a stream may have sent the page that its reader has not taken yet.
 * Chrome reads what arrives into the page's stream as it arrives (a
 * reader that waits gets it at once, and a reset loses what was not read);
 * past this, the rest waits in QUIC's own window.
 */
const WINDOW = 256 * 1024;
/** a close's reason as it goes out: at most 1024 bytes of UTF-8, cut at a character */
function reasonOf(reason) {
  const bytes = new TextEncoder().encode(reason);
  if (bytes.byteLength <= 1024) return reason;
  let end = 1024;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/** a WebTransport code a stomp-h3 rejection names ("reset 7", "stop 9"), if any */
const codeOf = (error) => {
  const match = /^(?:reset|stop) (\d+)/.exec(String(error?.message ?? error));
  return match ? Number(match[1]) : undefined;
};

export function serveSession(session, port) {
  const post = (message, buffer) => port.postMessage(message, buffer ? [buffer] : []);
  /** a copy out of wasm is ours to transfer */
  const bufferOf = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);
  /** stream ids to stomp-h3 handles; a page stream waits for its open */
  const handles = new Map();
  /** the sides of each stream still in use ('r', 'w'): its handle is released when none is */
  const sides = new Map();
  let incoming = 0;
  let over = false;
  /** the page closed the session: its port closing after says nothing more */
  let closing = false;
  const finish = () => {
    if (over) return;
    over = true;
    port.close();
  };

  const track = (id, handle, open) => {
    handles.set(id, handle);
    sides.set(id, new Set(open));
  };
  const side = (write) => (write ? "w" : "r");
  /** one side of a stream is done with: false if it already was */
  const done = (id, write) => {
    const open = sides.get(id);
    if (!open?.delete(side(write))) return false;
    if (open.size) return true;
    const handle = handles.get(id);
    sides.delete(id);
    handles.delete(id);
    void handle?.then(
      (handle) => over || session.release(handle),
      () => {},
    );
    return true;
  };
  /** a send side: the peer's STOP_SENDING ends it at once, as natively, a write waiting or not */
  const watchStop = (id, handle) =>
    session.stopped?.(handle).then(
      (code) => {
        if (code === undefined || over || !done(id, true)) return;
        post({ t: "e", id, w: true, code });
      },
      () => {},
    );
  /** a task later: what the session's streams heard in the same turn reaches the page first */
  const after = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** receive sides' errors posted a task late, which the session's end waits for */
  const late = new Set();
  const fail = (id, write, error) => {
    if (over) return;
    // A reset that comes with the peer's STOP_SENDING (a server closing
    // as webtransport-go does) reaches the page after it, as natively:
    // Chrome errors the writable first. stomp-h3 hears the stop a hop
    // later than a read hears the reset, in the same turn.
    const stopMayCome = !write && session.stopped !== undefined && !!sides.get(id)?.has("w");
    if (!done(id, write)) return;
    const code = codeOf(error);
    const message = {
      t: "e",
      id,
      ...(write ? { w: true } : {}),
      ...(code === undefined ? {} : { code }),
    };
    if (!stopMayCome) return void post(message);
    const posted = after().then(() => {
      late.delete(posted);
      if (!over) post(message);
    });
    late.add(posted);
  };
  /** each receive side's credit: the page's reader took all it was sent */
  const credits = new Map();
  /** a receive side: read as it comes, up to WINDOW ahead of the page's reader */
  const receive = (id, handle) => {
    let ahead = 0;
    let ended = false;
    let wait;
    const end = () => {
      if (ended) return false;
      ended = true;
      credits.delete(id);
      wait?.();
      return true;
    };
    credits.set(id, () => {
      ahead = 0;
      wait?.();
      wait = undefined;
    });
    const stopped = (error) => {
      if (end()) fail(id, false, error);
    };
    void (async () => {
      for (;;) {
        if (ahead >= WINDOW) await new Promise((resolve) => (wait = resolve));
        if (ended || over) return;
        const bytes = await session.read(handle, CHUNK);
        if (ended || over) return;
        if (!bytes) {
          end();
          post({ t: "b", id });
          return void done(id, false);
        }
        ahead += bytes.byteLength;
        const buffer = bufferOf(bytes);
        post({ t: "b", id, b: buffer }, buffer);
      }
    })().catch(stopped);
    // a reset while the page's reader is behind ends it now, as natively
    session.reset_received?.(handle).then(
      (code) => code === undefined || stopped(new Error(`reset ${code}`)),
      () => {},
    );
    return end;
  };
  const ends = new Map();
  const withHandle = (id, run) => {
    const handle = handles.get(id);
    if (handle) void handle.then(run, () => {});
  };

  port.onmessage = ({ data }) => {
    if (over) return;
    const { id } = data;
    switch (data.t) {
      case "d":
        session.send_datagram(new Uint8Array(data.b));
        break;
      case "o": {
        const opening = data.uni ? session.open_uni() : session.open_bi();
        track(id, opening, data.uni ? "w" : "rw");
        opening.then(
          (handle) => {
            post({ t: "n", id });
            watchStop(id, handle);
            if (!data.uni) ends.set(id, receive(id, handle));
          },
          (error) => fail(id, true, error),
        );
        break;
      }
      case "w":
        withHandle(id, (handle) =>
          session.write(handle, new Uint8Array(data.b)).then(
            () => post({ t: "a", id }),
            (error) => fail(id, true, error),
          ),
        );
        break;
      case "f":
        withHandle(id, (handle) =>
          session.finish(handle).then(
            () => {
              post({ t: "a", id });
              done(id, true);
            },
            (error) => fail(id, true, error),
          ),
        );
        break;
      case "r":
      case "s":
        withHandle(id, (handle) => {
          const write = data.t === "r";
          // (ended already: the peer's reset, stop or FIN came first)
          if (!write) ends.get(id)?.();
          if (!done(id, write)) return;
          if (write) session.reset(handle, data.code);
          else session.stop(handle, data.code);
        });
        break;
      case "p":
        credits.get(id)?.();
        break;
      case "c":
        closing = true;
        session.close(data.code >>> 0, reasonOf(data.reason));
        break;
    }
  };
  // the page is gone (its document unloaded, its worker ended): so is
  // its session
  port.addEventListener("close", () => {
    if (over) return;
    if (!closing) session.close(0, "");
    finish();
  });
  port.start();

  // the server's streams, as they come
  const accept = async (uni) => {
    for (;;) {
      const handle = await (uni ? session.accept_uni() : session.accept_bi());
      if (handle === undefined || over) return;
      const id = --incoming;
      track(id, Promise.resolve(handle), uni ? "r" : "rw");
      post({ t: "i", id, ...(uni ? { uni } : {}) });
      if (!uni) watchStop(id, handle);
      ends.set(id, receive(id, handle));
    }
  };
  accept(false).catch(() => {});
  accept(true).catch(() => {});
  (async () => {
    for (;;) {
      const datagram = await session.read_datagram();
      if (!datagram || over) return;
      const buffer = bufferOf(datagram);
      post({ t: "D", b: buffer }, buffer);
    }
  })().catch(() => {});
  // (a task later, and after the streams' late errors: what the
  // session's streams heard before it ended reaches the page first)
  const settled = async () => {
    await after();
    await Promise.all(late);
  };
  session.closed().then(
    async ({ closeCode, reason }) => {
      await settled();
      if (!over) post({ t: "Z", code: closeCode, reason });
      finish();
    },
    async () => {
      await settled();
      if (!over) post({ t: "L" });
      finish();
    },
  );
}
