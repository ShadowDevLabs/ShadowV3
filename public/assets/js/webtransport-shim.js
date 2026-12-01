// WebTransport in proxied pages (src/server/webtransport-relay.mjs has the other half).
//
// Scramjet doesn't proxy WebTransport, so a page's `new WebTransport(url)` connects straight from the
// browser. That's the best case (no server in the middle, the browser's own QUIC), so it's tried
// first. If the network blocks the host, the same session is carried over a WebSocket to Shadow's
// relay. The page gets one object either way, with the standard API: ready, closed, close(),
// datagrams, uni- and bidirectional streams, getStats().
//
// installWebTransport(win, options) replaces win.WebTransport. Built here in the shell, but every
// promise and stream handed to the page is made with the page's own constructors.
//
// Modes: "auto" (direct, then relay), "direct" (the browser's own, untouched), "relay" (always
// through Shadow).
//
// Everything lives in wtCore() and uses nothing from outside it, so the same code can also be
// injected as text into a page's own workers (wtWorkerPreamble), where the shell can't reach.

export function wtCore(NativeWebSocket, NativeWebTransport) {
  const T = {
    DATAGRAM: 0x01, UNI_OPEN: 0x02, BIDI_OPEN: 0x03, STREAM_DATA: 0x04, STREAM_FIN: 0x05,
    STREAM_RESET: 0x06, STREAM_STOP: 0x07, CLOSE: 0x08,
    READY: 0x10, S_DATAGRAM: 0x11, S_UNI_OPEN: 0x12, S_BIDI_OPEN: 0x13, S_STREAM_DATA: 0x14,
    S_STREAM_FIN: 0x15, S_STREAM_RESET: 0x16, CLOSED: 0x17, FAILED: 0x18,
  };
  const DIRECT_TIMEOUT = 3500;

  /** Hosts whose direct connection failed this session: straight to the relay next time. */
  const blockedHosts = new Set();
  /** Windows already done (kept here, not as a page-visible marker). */
  const installed = new WeakSet();

  function encode(type, id, payload) {
    const body = payload ? new Uint8Array(payload.buffer ?? payload, payload.byteOffset ?? 0, payload.byteLength) : null;
    const out = new Uint8Array(5 + (body?.byteLength ?? 0));
    out[0] = type;
    new DataView(out.buffer).setUint32(1, id >>> 0);
    if (body) out.set(body, 5);
    return out;
  }
  const u32 = (n) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n >>> 0);
    return b;
  };
  const codeReason = (code, reason = "") => {
    const text = new TextEncoder().encode(String(reason).slice(0, 120));
    const out = new Uint8Array(4 + text.length);
    out.set(u32(code));
    out.set(text, 4);
    return out;
  };
  const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength)));

  // The channel to Shadow's relay. Over HTTP/3 when the shell found UDP gets through (h3 = { url,
  // hashes }): one reliable stream carries the relay's frames ([u32 BE length][frame]) and game
  // datagrams go as QUIC datagrams ([type][payload]), so a lost packet doesn't hold up the rest. If
  // that doesn't come up quickly it becomes the WebSocket (TCP), and stays that for this page. Either
  // way it looks like a WebSocket to relaySession.
  let h3Down = false;
  const H3_TIMEOUT = 2500;
  function openChannel(relayUrl, h3) {
    if (!h3?.url || h3Down || !NativeWebTransport) return new NativeWebSocket(relayUrl);
    const ch = { binaryType: "arraybuffer", onopen: null, onmessage: null, onerror: null, onclose: null };
    let inner = null;
    let state = 0;
    let buffered = 0;
    let wt, writer, dgWriter;
    let maxDg = 1024;
    Object.defineProperty(ch, "readyState", { get: () => (inner ? inner.readyState : state) });
    Object.defineProperty(ch, "bufferedAmount", { get: () => (inner ? inner.bufferedAmount : buffered) });
    const end = () => {
      if (inner || state === 3) return;
      state = 3;
      ch.onclose?.({ code: 1006 });
    };
    const fallback = () => {
      if (inner || state === 3) return;
      h3Down = true;
      try { wt?.close(); } catch {}
      inner = new NativeWebSocket(relayUrl);
      inner.binaryType = "arraybuffer";
      inner.onopen = (e) => ch.onopen?.(e);
      inner.onmessage = (e) => ch.onmessage?.(e);
      inner.onerror = (e) => ch.onerror?.(e);
      inner.onclose = (e) => ch.onclose?.(e);
    };
    const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    try {
      wt = new NativeWebTransport(h3.url, h3.hashes?.length ? { serverCertificateHashes: h3.hashes.map((h) => ({ algorithm: "sha-256", value: bytesOf(h) })) } : {});
      wt.closed.catch(() => {});
    } catch {
      fallback();
      return ch;
    }
    const timer = setTimeout(fallback, H3_TIMEOUT);
    const readStream = async (readable) => {
      const reader = readable.getReader();
      let buf = new Uint8Array(0);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const joined = new Uint8Array(buf.byteLength + value.byteLength);
        joined.set(buf);
        joined.set(value, buf.byteLength);
        buf = joined;
        while (buf.byteLength >= 4) {
          const n = new DataView(buf.buffer, buf.byteOffset).getUint32(0);
          if (buf.byteLength < 4 + n) break;
          const frame = buf.slice(4, 4 + n);
          buf = buf.subarray(4 + n);
          ch.onmessage?.({ data: frame.buffer });
        }
      }
    };
    const readDatagrams = async () => {
      const reader = wt.datagrams.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value.byteLength) continue;
        const frame = new Uint8Array(value.byteLength + 4); // [type][u32 id 0][payload]
        frame[0] = value[0];
        frame.set(value.subarray(1), 5);
        ch.onmessage?.({ data: frame.buffer });
      }
    };
    wt.ready.then(
      async () => {
        if (inner) return;
        clearTimeout(timer);
        try {
          const stream = await wt.createBidirectionalStream();
          writer = stream.writable.getWriter();
          dgWriter = wt.datagrams.writable.getWriter();
          maxDg = wt.datagrams.maxDatagramSize || maxDg;
          state = 1;
          readStream(stream.readable).catch(() => {}).finally(end);
          readDatagrams().catch(() => {});
          wt.closed.then(end, end);
          ch.onopen?.({});
        } catch {
          fallback();
        }
      },
      () => {
        clearTimeout(timer);
        fallback();
      },
    );
    ch.send = (data) => {
      if (inner) return inner.send(data);
      if (state !== 1) return;
      const text = typeof data === "string";
      const bytes = text ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
      if (!text && bytes[0] === T.DATAGRAM && bytes.byteLength - 4 <= maxDg) {
        const dg = new Uint8Array(bytes.byteLength - 4);
        dg[0] = T.DATAGRAM;
        dg.set(bytes.subarray(5), 1);
        dgWriter.write(dg).catch(() => {}); // unreliable: never awaited
        return;
      }
      const out = new Uint8Array(4 + bytes.byteLength);
      new DataView(out.buffer).setUint32(0, bytes.byteLength);
      out.set(bytes, 4);
      buffered += out.byteLength;
      writer.write(out).then(() => (buffered -= out.byteLength), end);
    };
    ch.close = () => {
      if (inner) return inner.close();
      try { writer?.close().catch(() => {}); } catch {}
      setTimeout(() => { try { wt.close(); } catch {} }, 50);
      end();
    };
    return ch;
  }

  /**
   * One relayed session: the same surface as a native WebTransport, built from the page's classes.
   */
  function relaySession(win, relayUrl, url, options, onStatus, native = null, h3 = null) {
    const P = win.Promise;
    const error = (message, init = {}) => {
      try {
        return new win.WebTransportError(message, init);
      } catch {
        const e = new win.Error(message);
        e.name = "WebTransportError";
        return Object.assign(e, { source: init.source ?? "session", streamErrorCode: init.streamErrorCode ?? null });
      }
    };

    let resolveReady, rejectReady, resolveClosed, rejectClosed;
    const ready = new P((res, rej) => ((resolveReady = res), (rejectReady = rej)));
    const closed = new P((res, rej) => ((resolveClosed = res), (rejectClosed = rej)));
    ready.catch(() => {});
    closed.catch(() => {});

    // Restricted Roblox joins use the mirror WebSocket, which carries the host-only session cookie.
    // Role-restricted Roblox over HTTP/3 needs the shell's signed ticket (no cookies there).
    const restricted = h3?.restrictRoblox && !h3.ticket && (native || /(^|\.)roblox\.com\.?$/i.test(new URL(url).hostname));
    const ws = openChannel(relayUrl, restricted ? null : h3);
    ws.binaryType = "arraybuffer";
    let state = "connecting";
    let maxDatagramSize = 1200;
    let nextId = 0; // even: ours
    const stats = { bytesSent: 0, bytesReceived: 0, packetsSent: 0, packetsReceived: 0, datagrams: { droppedIncoming: 0, expiredIncoming: 0, expiredOutgoing: 0, lostOutgoing: 0 } };
    const send = (type, id, payload) => {
      if (ws.readyState !== 1) return false;
      const frame = encode(type, id, payload);
      ws.send(frame);
      stats.bytesSent += frame.byteLength;
      stats.packetsSent++;
      return true;
    };

    // Incoming streams, by id: the page-side ReadableStream's controller.
    const incomingControllers = new Map();
    let datagramController, uniController, bidiController;
    const datagramReadable = new win.ReadableStream({ start: (c) => (datagramController = c) }, { highWaterMark: 64 });
    const incomingUnidirectionalStreams = new win.ReadableStream({ start: (c) => (uniController = c) });
    const incomingBidirectionalStreams = new win.ReadableStream({ start: (c) => (bidiController = c) });

    const readableFor = (id) =>
      new win.ReadableStream({
        start: (c) => incomingControllers.set(id, c),
        cancel: (reason) => {
          incomingControllers.delete(id);
          send(T.STREAM_STOP, id, u32(typeof reason === "number" ? reason : 0));
        },
      });
    const writableFor = (id) =>
      new win.WritableStream({
        write: (chunk) => {
          if (state !== "connected") throw error("Session is closed", { source: "stream" });
          const bytes = chunk instanceof Uint8Array || chunk instanceof win.Uint8Array ? chunk : new Uint8Array(chunk.buffer ?? chunk);
          for (let at = 0; at < bytes.byteLength; at += 256 * 1024) send(T.STREAM_DATA, id, bytes.subarray(at, at + 256 * 1024));
          // Backpressure: hold the page's next write while the socket is backed up.
          if (ws.bufferedAmount > 4 << 20) return new P((resolve) => {
            const wait = () => (ws.bufferedAmount < 1 << 20 || ws.readyState !== 1 ? resolve() : setTimeout(wait, 10));
            wait();
          });
        },
        close: () => void send(T.STREAM_FIN, id),
        abort: (reason) => void send(T.STREAM_RESET, id, u32(typeof reason === "number" ? reason : 0)),
      });

    const makeDatagramWritable = () =>
      new win.WritableStream({
        write: (chunk) => {
          const bytes = chunk instanceof Uint8Array || chunk instanceof win.Uint8Array ? chunk : new Uint8Array(chunk.buffer ?? chunk);
          if (state !== "connected" || bytes.byteLength > maxDatagramSize) {
            stats.datagrams.lostOutgoing++;
            return; // datagrams are unreliable: dropped, never an error
          }
          if (ws.bufferedAmount > 1 << 20) return void stats.datagrams.lostOutgoing++;
          send(T.DATAGRAM, 0, bytes);
        },
      });
    const datagramWritable = makeDatagramWritable();

    const finish = (how, value) => {
      if (state === "closed" || state === "failed") return;
      const wasReady = state === "connected";
      state = how === "closed" ? "closed" : "failed";
      const err = how === "failed" ? error(value || "Connection failed") : null;
      for (const c of incomingControllers.values()) try { err ? c.error(err) : c.close(); } catch {}
      incomingControllers.clear();
      for (const c of [datagramController, uniController, bidiController]) try { err ? c.error(err) : c.close(); } catch {}
      if (!wasReady) rejectReady(err ?? error("Session closed before it was ready"));
      if (err) rejectClosed(err);
      else resolveClosed(value);
      try { ws.close(); } catch {}
    };

    ws.onopen = () => {
      const hashes = (options?.serverCertificateHashes ?? []).map((h) => toBase64(h.value));
      const ticket = h3?.ticket || undefined;
      ws.send(JSON.stringify(native ? { url, hashes, ticket, native: native === true ? true : { joinScript: native } } : { url, hashes, ticket }));
    };
    ws.onmessage = ({ data }) => {
      if (typeof data === "string") return;
      const bytes = new Uint8Array(data);
      if (bytes.byteLength < 5) return;
      stats.bytesReceived += bytes.byteLength;
      stats.packetsReceived++;
      const type = bytes[0];
      const id = new DataView(data).getUint32(1);
      const payload = bytes.subarray(5);
      switch (type) {
        case T.READY:
          maxDatagramSize = new DataView(data).getUint32(5);
          state = "connected";
          onStatus?.("relay", url);
          resolveReady(undefined);
          break;
        case T.S_DATAGRAM:
          if ((datagramController.desiredSize ?? 1) > 0) datagramController.enqueue(new win.Uint8Array(payload));
          else stats.datagrams.droppedIncoming++;
          break;
        case T.S_UNI_OPEN:
          uniController.enqueue(readableFor(id));
          break;
        case T.S_BIDI_OPEN:
          bidiController.enqueue({ readable: readableFor(id), writable: writableFor(id) });
          break;
        case T.S_STREAM_DATA:
          try { incomingControllers.get(id)?.enqueue(new win.Uint8Array(payload)); } catch {}
          break;
        case T.S_STREAM_FIN:
          try { incomingControllers.get(id)?.close(); } catch {}
          incomingControllers.delete(id);
          break;
        case T.S_STREAM_RESET: {
          const code = payload.byteLength >= 4 ? new DataView(data).getUint32(5) : 0;
          try { incomingControllers.get(id)?.error(error("Stream reset", { source: "stream", streamErrorCode: code })); } catch {}
          incomingControllers.delete(id);
          break;
        }
        case T.CLOSED: {
          const closeCode = payload.byteLength >= 4 ? new DataView(data).getUint32(5) : 0;
          finish("closed", { closeCode, reason: new TextDecoder().decode(payload.subarray(4)) });
          break;
        }
        case T.FAILED:
          finish("failed", new TextDecoder().decode(payload));
          break;
      }
    };
    ws.onerror = () => finish("failed", "Couldn't reach Shadow's relay");
    ws.onclose = () => finish(state === "connected" ? "failed" : "failed", state === "connected" ? "Connection lost" : "Couldn't reach Shadow's relay");

    const session = {
      ready,
      closed,
      get draining() { return new P(() => {}); },
      reliability: "reliable-only",
      congestionControl: "default",
      datagrams: {
        readable: datagramReadable,
        writable: datagramWritable,
        createWritable: makeDatagramWritable,
        get maxDatagramSize() { return maxDatagramSize; },
        incomingHighWaterMark: 64,
        outgoingHighWaterMark: 64,
        incomingMaxAge: null,
        outgoingMaxAge: null,
      },
      incomingUnidirectionalStreams,
      incomingBidirectionalStreams,
      createUnidirectionalStream: async () => {
        await ready;
        const id = (nextId += 2);
        send(T.UNI_OPEN, id);
        return writableFor(id);
      },
      createBidirectionalStream: async () => {
        await ready;
        const id = (nextId += 2);
        send(T.BIDI_OPEN, id);
        return { readable: readableFor(id), writable: writableFor(id) };
      },
      close: ({ closeCode = 0, reason = "" } = {}) => {
        if (state === "connected") send(T.CLOSE, 0, codeReason(closeCode, reason));
        finish("closed", { closeCode, reason });
      },
      getStats: async () => ({ ...stats, datagrams: { ...stats.datagrams }, smoothedRtt: null, minRtt: null }),
    };
    // `instanceof WebTransport` holds, as for the browser's own (own properties shadow its getters).
    if (win.WebTransport?.prototype) Object.setPrototypeOf(session, win.WebTransport.prototype);
    return session;
  }

  /**
   * Replaces win.WebTransport. `options`: { mode: "auto" | "direct" | "relay", relayUrl, onStatus(kind, url),
   * nativeJoinFor(url) }. nativeJoinFor returns the join script for a desktop-joined Roblox server
   * (roblox-join.js): those sessions always go to the relay, whatever the mode, since only it can reach them.
   */
  function installWebTransport(win, { mode = "auto", relayUrl, onStatus, nativeJoinFor, h3 = null } = {}) {
    const h3Now = () => (typeof h3 === "function" ? h3() : h3);
    const Native = win.WebTransport;
    if ((mode === "direct" && !nativeJoinFor) || installed.has(win)) return;
    installed.add(win);
    if (!Native && mode === "auto") mode = "relay";

    function ShadowWebTransport(url, options = {}) {
      if (!new.target) throw new win.TypeError("Failed to construct 'WebTransport': Please use the 'new' operator");
      const target = new URL(url, win.location.href).href; // page URLs are already real ones here
      const host = new URL(target).host;
      const native = nativeJoinFor?.(target);
      if (native) return relaySession(win, relayUrl, target, options, onStatus, native, h3Now());
      if (mode === "direct") return new Native(url, options);
      if (mode === "relay" || blockedHosts.has(host)) return relaySession(win, relayUrl, target, options, onStatus, null, h3Now());

      // auto: the browser's own first. Fall back if it doesn't connect in time.
      const direct = new Native(target, options);
      const timeout = new win.Promise((resolve) => setTimeout(() => resolve("timeout"), DIRECT_TIMEOUT));
      const outcome = win.Promise.race([direct.ready.then(() => "ok", () => "failed"), timeout]);
      // A facade that starts as the direct session and switches to the relay if that fails.
      let active = null;
      let resolveReady, rejectReady;
      const ready = new win.Promise((res, rej) => ((resolveReady = res), (rejectReady = rej)));
      let resolveClosed, rejectClosed;
      const closed = new win.Promise((res, rej) => ((resolveClosed = res), (rejectClosed = rej)));
      ready.catch(() => {});
      closed.catch(() => {});
      // Streams the page may grab before the choice is made, fed from whichever session wins.
      let dgIn, uniIn, bidiIn;
      const datagramReadable = new win.ReadableStream({ start: (c) => (dgIn = c) }, { highWaterMark: 64 });
      const uniReadable = new win.ReadableStream({ start: (c) => (uniIn = c) });
      const bidiReadable = new win.ReadableStream({ start: (c) => (bidiIn = c) });
      let datagramWriter = null;
      const pendingDatagrams = [];
      const makeDatagramWritable = () =>
        new win.WritableStream({
          write: (chunk) => {
            if (datagramWriter) return void datagramWriter.write(chunk).catch(() => {});
            if (pendingDatagrams.length < 32) pendingDatagrams.push(chunk);
          },
        });
      const forward = async (readable, controller) => {
        const reader = readable.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if ((controller.desiredSize ?? 1) > 0 || controller === uniIn || controller === bidiIn) controller.enqueue(value);
          }
          controller.close();
        } catch (e) {
          try { controller.error(e); } catch {}
        }
      };
      const adopt = (session, kind) => {
        active = session;
        session.ready.then(
          () => {
            datagramWriter = (session.datagrams.createWritable?.() ?? session.datagrams.writable).getWriter();
            for (const chunk of pendingDatagrams.splice(0)) datagramWriter.write(chunk).catch(() => {});
            forward(session.datagrams.readable, dgIn);
            forward(session.incomingUnidirectionalStreams, uniIn);
            if (session.incomingBidirectionalStreams) forward(session.incomingBidirectionalStreams, bidiIn);
            if (kind === "direct") onStatus?.("direct", target);
            resolveReady(undefined);
          },
          (e) => rejectReady(e),
        );
        session.closed.then(resolveClosed, rejectClosed);
      };
      outcome.then((result) => {
        if (result === "ok") return adopt(direct, "direct");
        try { direct.close(); } catch {}
        blockedHosts.add(host);
        adopt(relaySession(win, relayUrl, target, options, onStatus, null, h3Now()), "relay");
      });

      // Own properties via defineProperties: the native prototype has getter-only ones of the same names.
      const facade = Object.create(Native?.prototype ?? Object.prototype);
      const own = (value) => ({ value, enumerable: true, configurable: true });
      const getter = (get) => ({ get, enumerable: true, configurable: true });
      Object.defineProperties(facade, {
        ready: own(ready),
        closed: own(closed),
        datagrams: own({
          readable: datagramReadable,
          writable: makeDatagramWritable(),
          createWritable: makeDatagramWritable,
          get maxDatagramSize() { return active?.datagrams?.maxDatagramSize ?? 1200; },
        }),
        incomingUnidirectionalStreams: own(uniReadable),
        incomingBidirectionalStreams: own(bidiReadable),
        createUnidirectionalStream: own(async (...args) => (await ready, active.createUnidirectionalStream(...args))),
        createBidirectionalStream: own(async (...args) => (await ready, active.createBidirectionalStream(...args))),
        close: own((info) => (active ? active.close(info) : outcome.then(() => active?.close(info)))),
        getStats: own(async () => (await ready, active.getStats?.() ?? {})),
        reliability: getter(() => active?.reliability ?? "pending"),
        congestionControl: getter(() => active?.congestionControl ?? "default"),
      });
      return facade;
    }
    ShadowWebTransport.prototype = Native?.prototype ?? Object.prototype;
    Object.defineProperty(ShadowWebTransport, "name", { value: "WebTransport" });
    // Pages feature-detect with `"WebTransport" in window` and toString() checks: look native.
    ShadowWebTransport.toString = () => "function WebTransport() { [native code] }";
    try {
      Object.defineProperty(win, "WebTransport", { value: ShadowWebTransport, writable: true, configurable: true });
    } catch {
      win.WebTransport = ShadowWebTransport;
    }
  }

  return { installWebTransport };
}

// The shell's WebSocket: not proxied.
export const { installWebTransport } = wtCore(globalThis.WebSocket, globalThis.WebTransport);

/**
 * Source to put at the very top of a worker script, before Scramjet's own: it keeps the worker's
 * real WebSocket and replaces its WebTransport. Desktop-joined Roblox servers (*.qdmux.roblox.com)
 * go to the relay, which looks their join up itself (the worker can't know it); the rest as usual.
 */
export function wtWorkerPreamble(relayUrl, h3 = null) {
  const native = (u) => {
    try {
      return /\.qdmux\.roblox\.com$/i.test(new URL(u).hostname) || null;
    } catch {
      return null;
    }
  };
  return `;(() => { try { (${wtCore})(self.WebSocket, self.WebTransport).installWebTransport(self, { mode: "direct", relayUrl: ${JSON.stringify(relayUrl)}, nativeJoinFor: ${native}, h3: ${JSON.stringify(h3)} }); } catch (e) { console.warn("[shadow] worker WebTransport setup failed", e); } })();\n`;
}
