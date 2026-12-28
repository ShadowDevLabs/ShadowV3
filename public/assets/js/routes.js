// Which relay the tabs' connection goes through. Usually Shadow's own path on this mirror; two things
// can come before it, and this moves the transport when either starts or stops working:
//   - a member's route: a module only their account gets (tabs.js loadExtras)
//   - a direct relay (SHADOW_DIRECT_RELAYS): FinalWisp's own TLS on another hostname, without Caddy in
//     between. Tried in the background once the proxy is up, so a network that blocks it costs nothing.
const REQUIRED = "shadow-route-required"; // the member's route must not be skipped when it can't load
const PROBE_MS = 4000;
const RETRY_DIRECT = 10 * 60_000;

export class Routes {
  /** `onChange()`: call setTransport again. */
  constructor(onChange) {
    this.onChange = onChange;
    this.ready = Promise.resolve();
    this.member = null; // { route(): {url, live} | null, lost() }
    this.direct = null;
    this.relays = [];
    this.current = null; // the address in use, or null for Shadow's own
    this.watcher = null;
    this.losses = new Map();
    this.waiting = new Set(); // requests not answered yet
  }

  /** The address to use instead of Shadow's own, or null. `ownServer`: no custom server is set. */
  async url(ownServer) {
    await this.ready;
    const theirs = this.member?.route();
    if (!this.member && localStorage.getItem(REQUIRED)) throw new Error("Your route couldn't be loaded.");
    if (theirs) return this.use(theirs.url, theirs.live);
    return this.use(ownServer ? this.direct : null, true);
  }

  // The transport keeps one client per address, so a tunnel that was lost comes back under a new one.
  address(url) {
    const again = url && this.losses.get(url);
    return again ? `${url}?${again}/` : url;
  }

  use(url, live) {
    const address = this.address(url);
    if (address !== this.current) this.unwatch();
    this.current = address;
    if (address && live && !this.watcher) this.watch(url, new WebSocket(address));
    return address;
  }

  unwatch() {
    const ws = this.watcher;
    this.watcher = null;
    ws?.close();
  }

  /** An idle connection of our own: the transport can hang on a dead tunnel, a closed socket can't. */
  watch(url, ws) {
    this.watcher = ws;
    ws.onclose = async () => {
      if (this.watcher !== ws) return;
      this.watcher = null;
      this.losses.set(url, (this.losses.get(url) ?? 0) + 1);
      if (url === this.direct) this.direct = null;
      else {
        // Refused over and over: don't spin.
        if (Date.now() - (this.lostAt ?? 0) < 2000) await new Promise((r) => setTimeout(r, 2000));
        this.lostAt = Date.now();
        await this.member?.lost();
      }
      await this.onChange();
      for (const give of [...this.waiting]) give(new Error("The relay connection was lost"));
    };
  }

  /** Moves the transport if the member's route is another one than the one in use. */
  async check() {
    const theirs = this.member?.route();
    if (this.current !== undefined && this.address(theirs?.url ?? this.direct) === this.current) return;
    await this.onChange();
  }

  /** Runs a request, giving up on it if its tunnel is lost before it's answered. */
  request(send) {
    return new Promise((resolve, reject) => {
      this.waiting.add(reject);
      Promise.resolve().then(send).then(resolve, reject).finally(() => this.waiting.delete(reject));
    });
  }

  /** Looks for a direct relay that answers from this network, now and every so often. */
  async findDirect(relays) {
    if (!relays?.length) return;
    // Everyone starts at a different one, so they share the load.
    const from = Math.floor(Math.random() * relays.length);
    const order = [...relays.slice(from), ...relays.slice(0, from)].slice(0, 3);
    const attempt = async () => {
      if (this.direct || document.hidden) return;
      for (const url of order) {
        const ws = await probe(this.address(url));
        if (!ws) continue;
        this.direct = url;
        if (this.member?.route()) ws.close();
        else {
          this.unwatch();
          this.watch(url, ws);
          this.current = this.address(url);
          await this.onChange();
        }
        return;
      }
    };
    await attempt();
    setInterval(attempt, RETRY_DIRECT);
  }
}

/** An open Wisp connection to `url`, or null. A Wisp server speaks first, so silence is a no. */
function probe(url) {
  return new Promise((resolve) => {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      return resolve(null);
    }
    const done = (ok) => {
      clearTimeout(timer);
      ws.onmessage = ws.onclose = null;
      if (!ok) ws.close();
      resolve(ok ? ws : null);
    };
    const timer = setTimeout(done, PROBE_MS, false);
    ws.onmessage = () => done(true);
    ws.onclose = () => done(false);
  });
}
