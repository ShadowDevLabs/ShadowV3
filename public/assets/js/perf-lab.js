// The hardware simulator and the performance tests (in the stats panel, perf.js).
// The shell runs them: the slowing down happens in the game's page (stomp-guest.js), in Shadow's test
// scene (bench-scene.js) and in the network (src/client/slow-network.js).
//
// What's real and what's estimated:
//   processor  preparing a frame really takes that many times as long
//   graphics   real extra work for the graphics card, sized from what a frame costs it
//   memory     a real limit on the engine's memory, from the next game that starts
//   network    real delay and bandwidth on everything loaded; the live game connection is left alone
import { openScene } from "./bench-scene.js";
import { weakHere } from "./roblox-player.js";
import { summary } from "./perf.js";
import { toast } from "./ui.js";

const OFF = { profile: "off", cpu: 1, gpu: 1, resolution: 1, memory: 0, latency: 0, mbps: 0 };
/** Times slower than this computer. A rough guess at each class next to a good desktop PC. */
export const PROFILES = {
  off: { name: "High-End PC", about: "This computer as it is, nothing slowed down", ...OFF },
  mid: { name: "Mid-Range PC", about: "A few years old, or a good laptop", ...OFF, cpu: 1.5, gpu: 2, latency: 10, mbps: 100 },
  low: { name: "Low-End PC", about: "An old or cheap laptop", ...OFF, cpu: 2.5, gpu: 4, memory: 1536, latency: 20, mbps: 50 },
  chromebook: { name: "Chromebook", about: "A typical school Chromebook", ...OFF, cpu: 4, gpu: 6, memory: 1536, latency: 30, mbps: 20 },
};
const LIMITS = { cpu: [1, 10], gpu: [1, 12], resolution: [0.25, 1], memory: [0, 2047], latency: [0, 1000], mbps: [0, 1000] };
const SETTLE = 3000; // ms after every change before counting

/** A simulation with every value within what makes sense. */
export function checked(sim) {
  const out = { ...OFF, profile: PROFILES[sim.profile] ? sim.profile : "off" };
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const n = Number(sim[key]);
    if (Number.isFinite(n)) out[key] = Math.min(max, Math.max(min, n));
  }
  if (out.memory && out.memory < 512) out.memory = 512;
  return out;
}

export class PerfLab {
  constructor(tabs) {
    this.tabs = tabs;
    this.sim = { ...OFF }; // until Shadow reloads: nobody should stay slowed down by accident
    this.results = [];
    this.running = null; // the test that's on
  }

  get simulating() {
    return Object.keys(LIMITS).some((key) => this.sim[key] !== OFF[key]);
  }
  profile(id) {
    return checked({ ...PROFILES[id], profile: id });
  }

  /** Slows things down from now on (the memory limit: from the next game that starts). */
  simulate(sim) {
    this.sim = checked(sim);
    for (const tab of this.tabs.tabsArr) this.tell(tab);
    this.network();
  }
  tell(tab) {
    const { cpu, gpu, resolution } = this.sim;
    if (tab.guest?.player) tab.guest.postMessage({ sim: { cpu, gpu, resolution } });
  }
  network() {
    const { latency, mbps, memory } = this.sim;
    this.tabs.stomp?.simulate({ latency, mbps, memory });
  }

  // ---------------------------------------------------------------- tests

  /** The open game tests can run in: the active tab, or the last one with a game. */
  game() {
    const { tabsArr, activeTabIndex } = this.tabs;
    return tabsArr[activeTabIndex]?.guest?.player ? tabsArr[activeTabIndex] : (tabsArr.findLast((tab) => tab.guest?.player) ?? null);
  }

  /**
   * Runs `scene` ("bench", "heavy", or "game": the open one) under every profile with every graphics
   * mode, `seconds` each, into `results`. Everything is back as it was after.
   */
  async test({ scene, profiles, modes, seconds }) {
    if (this.running) return;
    const game = scene === "game" ? this.game() : null;
    if (scene === "game" && !game) return void toast("Open a Roblox game first, then run the test.", { timeout: 4000 });
    const { tabs } = this;
    const before = { sim: this.sim, tab: tabs.tabsArr[tabs.activeTabIndex], panel: !!tabs.perf.el, graphics: tabs.graphics };
    const run = (this.running = { stopped: false, at: 0, of: profiles.length * modes.length, stats: null });
    run.ended = new Promise((resolve) => (run.stop = () => ((run.stopped = true), resolve())));
    const sleep = (ms) => Promise.race([new Promise((resolve) => setTimeout(resolve, ms)), run.ended]);
    this.results = [];
    try {
      if (game) tabs.switchTab(tabs.tabsArr.indexOf(game));
      tabs.perf.toggle(true, false);
      for (const profile of profiles)
        for (const mode of modes) {
          run.at++;
          const label = `Test ${run.at} of ${run.of}: ${PROFILES[profile].name}, ${mode}`;
          this.simulate(this.profile(profile));
          run.label = label;
          run.stats = null;
          let open = null;
          if (game) tabs.setGraphics({ mode, adapt: false }, false);
          else {
            open = openScene(scene, { mode, sim: this.sim, weak: weakHere(), label, onstats: (stats) => this.feed(stats), onstop: () => run.stop() });
            if (!open) throw new Error("This browser can't show the test scene: it has no WebGL 2.");
          }
          try {
            await sleep(SETTLE);
            run.stats = [];
            await sleep(seconds * 1000);
          } finally {
            open?.close();
          }
          if (run.stopped || (game && !tabs.tabsArr.includes(game))) return;
          const result = measured(run.stats);
          if (!result) throw new Error("The game drew no frames during the test. Keep its tab in front.");
          this.results.push({ scene, profile, mode, ...result });
        }
      toast("Performance test finished", { timeout: 2500 });
    } catch (e) {
      toast(e.message, { timeout: 6000 });
    } finally {
      this.running = null;
      this.simulate(before.sim);
      tabs.setGraphics(before.graphics, false);
      if (!before.panel) tabs.perf.toggle(false, false);
      const back = tabs.tabsArr.indexOf(before.tab);
      if (back !== -1 && back !== tabs.activeTabIndex) tabs.switchTab(back);
    }
  }

  /** Numbers from the test scene, or from a game (perf.js report). */
  feed(stats) {
    this.running?.stats?.push(stats);
    if (this.running) this.tabs.perf.feed(stats);
  }
}

/** One result from a run's stats. */
export function measured(stats) {
  const frames = stats.flatMap((s) => s.frames);
  if (frames.length < 2) return null;
  const mean = (key) => {
    const values = stats.map((s) => s[key]).filter((n) => n != null);
    return values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
  };
  const { avg, low } = summary(frames);
  const bounds = {};
  for (const { bound } of stats) if (bound) bounds[bound] = (bounds[bound] ?? 0) + 1;
  const last = stats.at(-1);
  return {
    fps: avg,
    low,
    ms: 1000 / avg,
    cpu: mean("cpu"),
    gpu: mean("gpu"),
    gpuMeasured: last.gpuMeasured,
    heap: last.heap,
    draws: mean("draws"),
    size: `${last.width} × ${last.height}`,
    bound: Object.entries(bounds).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
  };
}

