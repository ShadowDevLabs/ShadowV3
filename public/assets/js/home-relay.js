// Home relay, the shell's part (page: shadow://relay, server: src/server/accounts/home.mjs). When a
// signed-in member has it on, their tabs' Wisp connection goes to a tunnel that leaves from their own
// computer. This asks the account which way to go and moves the transport when that changes.
import { toast } from "/assets/js/ui.js";

const API = "/v1/api/account";
const HINT = "shadow-home-relay"; // the last known choice, for when the server can't be asked
const POLL = 20_000;

export class HomeRelay {
  /** `onChange()`: the route is different now; set the transport again. */
  constructor(onChange) {
    this.onChange = onChange;
    this.state = null;
    this.asked = 0;
    this.last = undefined; // the route in use: "home", "server" or "blocked"
    this.first = null;
    this.current = null; // the address in use
    this.watcher = null;
    this.losses = 0;
    this.lostAt = 0;
    this.waiting = new Set(); // requests not answered yet
    setInterval(() => !document.hidden && this.state?.on && this.refresh(), POLL);
    document.addEventListener("visibilitychange", () => !document.hidden && this.state?.on && this.refresh());
  }

  async load() {
    this.asked = Date.now();
    try {
      const offered = await fetch(API + "/enabled", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {}));
      if (!offered.home || !offered.member) this.state = { on: false };
      else {
        const r = await fetch(API + "/home", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        this.state = await r.json();
      }
      try {
        if (this.state.on) localStorage.setItem(HINT, JSON.stringify({ path: this.state.path, strict: this.state.strict }));
        else localStorage.removeItem(HINT);
      } catch {}
    } catch {
      // Shadow can't be asked. Someone who chose "only through home" must not slip out another way.
      if (!this.state) {
        try {
          const saved = JSON.parse(localStorage.getItem(HINT));
          if (saved?.path) this.state = { on: true, ready: false, strict: !!saved.strict, path: saved.path };
        } catch {}
      }
    }
    this.state ??= { on: false };
    return this.state;
  }

  get route() {
    const s = this.state;
    if (!s?.on || !s.path) return "server";
    return s.ready ? "home" : s.strict ? "blocked" : "server";
  }

  /** The Wisp address to use instead of Shadow's own, or null. Waits for the first answer only. */
  async url() {
    await (this.first ??= this.load());
    this.last = this.route;
    this.current = this.address();
    if (this.last === "home") this.watch();
    return this.current;
  }

  address() {
    if (this.route === "server") return null;
    // Blocked uses the same address: the broker refuses it until the computer is back. The count
    // makes a lost tunnel's address a new one, since the transport keeps one client per address.
    const again = this.losses ? `?${this.losses}/` : "";
    return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${this.state.path}${again}`;
  }

  /**
   * An idle tunnel of our own. The broker closes tunnels the moment the computer drops off, while
   * the transport can hang on a dead one, so this is what notices.
   */
  watch() {
    if (this.watcher) return;
    const ws = (this.watcher = new WebSocket(this.current));
    ws.onclose = () => {
      if (this.watcher !== ws) return;
      this.watcher = null;
      this.losses++;
      this.lost();
    };
  }

  async lost() {
    const now = Date.now();
    if (now - this.lostAt < 2000) await new Promise((r) => setTimeout(r, 2000)); // refused over and over: don't spin
    this.lostAt = now;
    await this.busy;
    await this.refresh();
    for (const give of [...this.waiting]) give(new Error("The home relay went away"));
  }

  /** Asks again, and moves the transport if the answer changed. */
  async refresh() {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const wasOn = !!this.state?.on;
      const s = await this.load();
      this.first ??= Promise.resolve(s);
      if (this.last === undefined || (this.route === this.last && this.address() === this.current)) return s;
      const from = this.last;
      if (this.route !== "home") {
        const old = this.watcher;
        this.watcher = null;
        old?.close();
      }
      await this.onChange(); // calls url()
      if (this.last === from) return s;
      if (this.last === "home") toast("Sites now see your home connection.", { title: "Home relay on", timeout: 3000 });
      else if (this.last === "blocked") toast("Sites won't load until your home computer is back.", { title: "Home computer offline", timeout: 8000 });
      else if (s.on && wasOn && from === "home") toast("Using Shadow's own connection until it's back.", { title: "Home computer offline", timeout: 6000 });
      return s;
    })().finally(() => (this.busy = null));
    return this.busy;
  }

  /** Runs a request over the home route, giving up on it if the tunnel is lost before it's answered. */
  request(send) {
    return new Promise((resolve, reject) => {
      this.waiting.add(reject);
      Promise.resolve().then(send).then(resolve, reject).finally(() => this.waiting.delete(reject));
    });
  }
}
