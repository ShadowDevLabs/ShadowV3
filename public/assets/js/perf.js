// Performance stats (Alt+I, View menu, command palette): a panel over the page with the frame rate of
// the Roblox game in the active tab, or of Shadow when it's something else, what the game costs the
// computer, and what holds it back. "Copy" puts it all on the clipboard for a bug report.
//
// A game runs in a process of its own, so its numbers come from Shadow's part in its page
// (stomp-guest.js), which only counts while the panel is open. Nothing here is made up: what the
// browser won't tell says so, and estimates are marked.
import { h, toast } from "./ui.js";
import { graphicsCard, weakHere, QUALITIES, RENDERER_KEY } from "./roblox-player.js";
import { PROFILES } from "./perf-lab.js";

const KEPT = 30_000; // ms of frames the average and the slowest 1% are taken over
const HISTORY = 120; // half seconds in the graph
const PING_EVERY = 3000;
const OPEN_KEY = "perf-panel";
const COMPACT_KEY = "perf-compact";

const BOUNDS = {
  none: "as fast as your display can show, or faster",
  saver: "but your browser's Energy Saver shows only 30 FPS",
  gpu: "held back by the graphics card",
  cpu: "held back by the processor",
  memory: "running out of memory",
  mixed: "processor and graphics card both busy",
};

/** FPS of the last second and over all `frames` (ms each), the slowest 1% of them, and the longest. */
export function summary(frames) {
  if (!frames.length) return { fps: 0, avg: 0, low: 0, ms: 0, worst: 0 };
  let recent = 0;
  let count = 0;
  for (let i = frames.length - 1; i >= 0 && recent < 1000; i--, count++) recent += frames[i];
  const slowest = [...frames].sort((a, b) => b - a).slice(0, Math.max(1, Math.round(frames.length / 100)));
  const mean = (list) => list.reduce((sum, ms) => sum + ms, 0) / list.length;
  return { fps: (count * 1000) / recent, avg: 1000 / mean(frames), low: 1000 / mean(slowest), ms: recent / count, worst: slowest[0] };
}

/** Whether the frame rate is steady: null, or what's wrong with it. */
export function trouble({ fps, avg, low }) {
  if (!fps) return null;
  if (fps < 28) return "Very slow";
  if (low < avg * 0.45) return "Stuttering";
  if (fps < 45) return "Slow";
  return null;
}

const megabytes = (bytes) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);
const UNKNOWN = "Not available";

export class PerfPanel {
  constructor(tabs) {
    this.tabs = tabs;
    this.compact = false;
    this.facts = {};
    this.#reset(null);
  }

  #reset(source) {
    this.source = source; // the tab the numbers are of; null: Shadow itself
    this.guest = source?.guest ?? null;
    this.frames = [];
    this.history = []; // { fps, ms } every half second
    this.game = null; // the last stats a game sent
  }

  /** As it was left. */
  async restore() {
    this.compact = (await this.tabs.settings.get(COMPACT_KEY)) === true;
    if ((await this.tabs.settings.get(OPEN_KEY)) === true) this.toggle(true, false);
  }

  toggle(on = !this.el, save = true) {
    if (on === !!this.el) return;
    if (save) this.tabs.settings.set(OPEN_KEY, on);
    if (on) this.#open();
    else this.#close();
  }

  #open() {
    const cell = (key, label) => {
      const value = (this.cells[key] = h("span", { class: "perf-value" }, "–"));
      return h("div", { class: "perf-cell" }, h("span", { class: "perf-label" }, label), value);
    };
    const button = (label, title, onclick) => h("button", { class: "perf-button", type: "button", title, onclick }, label);
    this.cells = {};
    this.title = h("span", { class: "perf-title" }, "Shadow");
    this.fps = h("span", { class: "perf-fps" }, "–");
    this.small = h("span", { class: "perf-small" });
    this.status = h("span", { class: "perf-status" }, "Measuring");
    this.graph = h("canvas", { class: "perf-graph", "aria-hidden": "true" });
    this.modes = h(
      "div",
      { class: "perf-modes", role: "group", "aria-label": "Graphics mode" },
      QUALITIES.map(([id, name]) => h("button", { type: "button", value: id, onclick: () => this.tabs.setGraphics({ mode: id }) }, name)),
    );
    const { lab } = this.tabs;
    const pick = (label, title, options, onpick) => {
      const el = h("select", { title, onchange: () => onpick(el.value) }, options.map(([value, text]) => h("option", { value }, text)));
      return [h("label", { class: "perf-option" }, label, el), el];
    };
    const [simulate, hardware] = pick("Simulate", "Runs games as if on slower hardware, until you change it back or reload Shadow. A rough guess; the memory limit applies to the next game you start.", Object.entries(PROFILES).map(([id, { name }]) => [id, id === "off" ? "Nothing" : name]), (id) => lab.simulate(lab.profile(id)));
    const [system, renderer] = pick("Graphics system", "For the next game you start. Try WebGL if games crash or flicker.", [["auto", "Auto"], ["webgpu", "WebGPU"], ["webgl", "WebGL"]], (v) => this.tabs.settings.set(RENDERER_KEY, v));
    this.tabs.settings.get(RENDERER_KEY).then((v) => (renderer.value = v || "auto"));
    this.hardware = hardware;
    this.adapt = h("input", { type: "checkbox", onchange: () => this.tabs.setGraphics({ adapt: this.adapt.checked }) });
    this.tester = button("Run test", "Compares this computer with the simulated one (or a Chromebook): in the open game, or in a test scene", () => this.#test());
    this.results = h("div", { class: "perf-rows", hidden: true });
    this.sizer = button("Compact", "Smaller or larger panel", () => this.#resize(!this.compact));
    this.note = h("p", { class: "perf-note" });
    const head = h(
      "div",
      { class: "perf-head" },
      h("i", { class: "perf-dot" }),
      this.title,
      this.small,
      this.sizer,
      h("button", { class: "perf-button perf-close", type: "button", "aria-label": "Close performance stats", title: "Close (Alt+I)", onclick: () => this.toggle(false) }, "✕"),
    );
    this.el = h(
      "section",
      { class: "perf-panel", "aria-label": "Performance stats" },
      head,
      h(
        "div",
        { class: "perf-body" },
        h("div", { class: "perf-main" }, h("div", { class: "perf-now" }, this.fps, h("span", { class: "perf-unit" }, "FPS")), cell("avg", "Average"), cell("low", "1% low"), cell("frame", "Frame time")),
        this.graph,
        this.status,
        h("div", { class: "perf-grid" }, cell("cpu", "CPU (est.)"), cell("gpu", "GPU"), cell("memory", "Memory"), cell("draws", "Draw calls"), cell("size", "Resolution"), cell("mode", "Graphics")),
        this.modes,
        h(
          "details",
          { class: "perf-more" },
          h("summary", {}, "Advanced"),
          h("div", { class: "perf-rows" }, cell("worst", "Longest freeze"), cell("refresh", "Display refresh"), cell("api", "Draws with"), cell("reserved", "Engine memory"), cell("card", "Graphics card"), cell("computer", "Computer"), cell("ping", "Ping to Shadow")),
          h("div", { class: "perf-options" }, h("label", { class: "perf-option", title: "Lowers the resolution a little, only while the graphics card is what slows the game down" }, "Adjust resolution by itself", this.adapt), system, simulate),
          this.results,
          h("div", { class: "perf-actions" }, button("Copy report", "Copy all numbers as text", () => this.#copy()), this.tester),
        ),
        this.note,
      ),
    );
    this.#dragBy(head);
    this.#resize(this.compact, false);
    document.body.append(this.el);

    const card = graphicsCard();
    this.#show("card", card.name || "Unknown");
    const memory = navigator.deviceMemory ? `, ${navigator.deviceMemory}${navigator.deviceMemory >= 8 ? "+" : ""} GB` : "";
    this.#show("computer", `${navigator.hardwareConcurrency} cores${memory}${weakHere() ? " (low-power)" : ""}`);
    this.note.textContent = card.software ? "No graphics card in use, so games will be very slow. Turn on graphics acceleration in your browser's settings." : "";

    let last = 0;
    const count = (now) => {
      if (!this.el) return;
      requestAnimationFrame(count);
      if (last && now - last < 5000 && !this.source && !this.tabs.lab.running) this.#add([now - last]);
      last = now;
    };
    requestAnimationFrame(count);
    this.timer = setInterval(() => this.#draw(), 500);
    this.#ping();
    this.pinger = setInterval(() => this.#ping(), PING_EVERY);
    this.follow();
  }

  /** One of the values that stay, kept as text too: what's on the page is ciphered (obfuscation.mjs). */
  #show(key, text) {
    this.facts[key] = text;
    this.cells[key].textContent = this.cells[key].title = text;
  }

  #resize(compact, save = true) {
    this.compact = compact;
    this.el.classList.toggle("compact", compact);
    this.sizer.textContent = compact ? "Expand" : "Compact";
    if (this.el.isConnected) this.#draw();
    if (save) this.tabs.settings.set(COMPACT_KEY, compact);
  }

  #close() {
    clearInterval(this.timer);
    clearInterval(this.pinger);
    this.guest?.postMessage({ watch: false });
    this.#reset(null);
    this.el.remove();
    this.el = null;
  }

  /** Takes the numbers from the active tab: its game's, if it's one. */
  follow() {
    if (!this.el) return;
    const active = this.tabs.tabsArr[this.tabs.activeTabIndex];
    const tab = active?.guest?.player ? active : null;
    if (tab === this.source && (tab?.guest ?? null) === this.guest) return;
    this.guest?.postMessage({ watch: false });
    this.#reset(tab);
    this.guest?.postMessage({ watch: true });
  }

  /** Numbers from a game (stomp-guest.js). */
  report(tab, stats) {
    if (!this.el || tab !== this.source) return;
    if (this.tabs.lab.running) this.tabs.lab.feed(stats);
    else this.feed(stats);
  }

  /** Numbers to show: a game's, or the test scene's (perf-lab.js). */
  feed(stats) {
    if (!this.el) return;
    if (this.game?.loading && !stats.loading) this.frames = []; // the numbers are of the game, not of loading it
    this.game = stats;
    this.#add(stats.frames);
  }

  #add(frames) {
    this.frames.push(...frames);
    let sum = 0;
    let i = this.frames.length;
    while (i > 0 && sum < KEPT) sum += this.frames[--i];
    if (i > 0) this.frames.splice(0, i);
  }

  #values() {
    const sum = summary(this.frames);
    const g = this.game;
    const some = this.frames.length > 1;
    const { graphics, lab } = this.tabs;
    const share = (ms) => `${Math.min(100, Math.round((ms / sum.ms) * 100))}%, ${ms.toFixed(1)} ms`;
    const values = {
      fps: some ? String(Math.round(sum.fps)) : "–",
      avg: some ? String(Math.round(sum.avg)) : "–",
      low: some ? String(Math.round(sum.low)) : "–",
      frame: some ? `${sum.ms.toFixed(1)} ms` : "–",
      worst: some ? `${Math.round(sum.worst)} ms` : "–",
      cpu: g?.cpu != null && some ? share(g.cpu) : UNKNOWN,
      gpu: g?.gpu != null && some ? `${share(g.gpu)}${g.gpuMeasured ? "" : " (est.)"}` : UNKNOWN,
      memory: g ? (g.heap ? megabytes(g.heap) : UNKNOWN) : performance.memory ? megabytes(performance.memory.usedJSHeapSize) : UNKNOWN,
      reserved: g?.reserved ? `${megabytes(g.reserved)} set aside` : UNKNOWN,
      draws: g?.draws != null ? `${g.draws} a frame` : UNKNOWN,
      size: g?.width && !g.loading ? `${g.width} × ${g.height}${g.full ? ` (${Math.round((g.width / g.full) * 100)}%)` : ""}` : "–",
      mode: `${QUALITIES.find(([id]) => id === graphics.mode)[1]}${graphics.adapt ? ", auto" : ""}`,
      api: g?.api || "–",
      refresh: g?.refresh ? `${Math.round(1000 / g.refresh)} Hz` : "–",
      sim: lab.simulating ? PROFILES[lab.sim.profile].name : "Nothing",
    };
    return { values, sum, some };
  }

  #draw() {
    this.follow();
    const { values, sum, some } = this.#values();
    const g = this.game;
    const { lab, graphics } = this.tabs;
    for (const [key, text] of Object.entries(values)) if (this.cells[key] && this.cells[key].textContent !== text) this.cells[key].textContent = text;
    this.fps.textContent = values.fps;
    this.small.textContent = this.compact ? `${values.fps} FPS  ${values.frame}` : lab.simulating ? `as ${values.sim}` : "";
    this.title.textContent = lab.running ? "Performance test" : this.source ? "Roblox game" : "Shadow";
    const wrong = some && !g?.loading ? trouble(sum) : null;
    this.el.dataset.state = !some || g?.loading ? "wait" : wrong ? (sum.fps < 28 ? "bad" : "warn") : "good";
    this.status.textContent = g?.loading ? "The game is loading" : !some ? "Measuring" : [wrong ?? "Smooth", (wrong ? g?.bound !== "none" : /^(none|saver)$/.test(g?.bound)) && BOUNDS[g?.bound]].filter(Boolean).join(", ");
    this.modes.hidden = !this.source || !!lab.running;
    for (const b of this.modes.children) b.setAttribute("aria-pressed", String(b.value === graphics.mode));
    if (this.adapt !== document.activeElement) this.adapt.checked = graphics.adapt;
    if (this.hardware !== document.activeElement) this.hardware.value = lab.sim.profile;
    this.tester.textContent = lab.running ? "Stop test" : "Run test";
    this.results.hidden = !lab.results.length;
    if (this.drawn !== lab.results || this.drawnCount !== lab.results.length) {
      this.drawn = lab.results;
      this.drawnCount = lab.results.length;
      this.results.replaceChildren(
        ...lab.results.map((r) => h("div", { class: "perf-cell" }, h("span", { class: "perf-label" }, r.profile === "off" ? "This computer" : `As ${PROFILES[r.profile].name}`), h("span", { class: "perf-value" }, `${Math.round(r.fps)} FPS, 1% low ${Math.round(r.low)}`))),
      );
    }
    if (some) this.history.push({ fps: sum.fps, ms: sum.ms });
    if (this.history.length > HISTORY) this.history.shift();
    if (!this.compact) this.#plot();
  }

  /** FPS over the last minute, filled; frame time as a thin line. The dashes are 60 and 30 FPS. */
  #plot() {
    const scale = devicePixelRatio || 1;
    const w = this.graph.clientWidth;
    const height = this.graph.clientHeight;
    if (!w) return;
    if (this.graph.width !== Math.round(w * scale)) {
      this.graph.width = Math.round(w * scale);
      this.graph.height = Math.round(height * scale);
    }
    const ctx = this.graph.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, height);
    const style = getComputedStyle(this.el);
    const top = Math.max(66, ...this.history.map((p) => p.fps)) * 1.05;
    const y = (fps) => height - 1 - (fps / top) * (height - 3);
    ctx.strokeStyle = style.getPropertyValue("--perf-line");
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    for (const fps of [30, 60]) {
      ctx.moveTo(0, y(fps));
      ctx.lineTo(w, y(fps));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (this.history.length < 2) return;
    const x = (i) => w - ((this.history.length - 1 - i) / (HISTORY - 1)) * w;
    const line = (value) => {
      ctx.beginPath();
      this.history.forEach((p, i) => ctx.lineTo(x(i), value(p)));
    };
    const accent = style.getPropertyValue("--perf-state");
    line((p) => y(p.fps));
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineTo(w, height);
    ctx.lineTo(x(0), height);
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.globalAlpha = 1;
    line((p) => height - 1 - (Math.min(p.ms, 66) / 66) * (height - 3));
    ctx.strokeStyle = style.getPropertyValue("--perf-second");
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  #test() {
    const { lab, graphics } = this.tabs;
    if (lab.running) return lab.running.stop();
    const other = lab.simulating ? lab.sim.profile : "chromebook";
    void lab.test({ scene: lab.game() ? "game" : "bench", profiles: ["off", other], modes: [graphics.mode], seconds: 10 });
  }

  async #ping() {
    const start = performance.now();
    let text = "No connection";
    try {
      await (await fetch("/v1/api/config", { cache: "no-store" })).arrayBuffer();
      text = `${Math.round(performance.now() - start)} ms`;
    } catch {}
    if (this.el) this.#show("ping", text);
  }

  async #copy() {
    const { values } = this.#values();
    const rows = { ...values, ...this.facts };
    const names = { fps: "FPS", avg: "Average", low: "1% low", frame: "Frame time", worst: "Longest freeze", cpu: "CPU (estimated)", gpu: "GPU", memory: "Memory", reserved: "Engine memory", draws: "Draw calls", size: "Resolution", refresh: "Display refresh", mode: "Graphics", api: "Draws with", sim: "Simulating", card: "Graphics card", computer: "Computer", ping: "Ping to Shadow" };
    const text = [this.source ? "Roblox game" : "Shadow", ...Object.entries(names).map(([key, name]) => `${name}: ${rows[key]}`), `Limited by: ${this.game?.bound ?? "unknown"}`, `Browser: ${navigator.userAgent}`].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast("Performance report copied", { timeout: 1800 });
    } catch {
      toast("Your browser didn't allow copying", { timeout: 2500 });
    }
  }

  #dragBy(head) {
    head.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const box = this.el.getBoundingClientRect();
      const dx = e.clientX - box.left;
      const dy = e.clientY - box.top;
      head.setPointerCapture(e.pointerId);
      const move = (m) => {
        this.el.style.left = `${Math.min(Math.max(0, m.clientX - dx), innerWidth - box.width)}px`;
        this.el.style.top = `${Math.min(Math.max(0, m.clientY - dy), innerHeight - box.height)}px`;
        this.el.style.right = "auto";
      };
      head.addEventListener("pointermove", move);
      head.addEventListener("lostpointercapture", () => head.removeEventListener("pointermove", move), { once: true });
    });
  }
}
