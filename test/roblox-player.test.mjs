// Roblox's player: resolution rules (public/assets/js/roblox-player.js), frame pacing and measuring
// (game-perf.js), the hardware simulator (perf-lab.js) and its network (src/client/slow-network.js).
import test from "node:test";
import assert from "node:assert/strict";
import { playerTuning, playerUrl, isWeak, qualityOr } from "../public/assets/js/roblox-player.js";
import { gamePerf } from "../public/assets/js/game-perf.js";

globalThis.window ??= { addEventListener() {} }; // the shell's modules reach for both as they load
globalThis.document ??= { addEventListener() {}, body: {}, documentElement: {} };
const { summary, trouble } = await import("../public/assets/js/perf.js");
const { checked, measured, PROFILES } = await import("../public/assets/js/perf-lab.js");

const { ratioFor, tuner, floorFor } = playerTuning();
const CHROMEBOOK = 1366 * 660; // its window

/** Steps a tuner through a computer that reaches `fps(ratio)`. Returns the ratios it used. */
function play(tune, fps, steps, ratio, bound = "gpu") {
  const used = [];
  for (let i = 0; i < steps; i++) used.push((ratio = tune({ fps: fps(ratio), hz: 60, bound })));
  return used;
}

/** FPS an engine reaches whose frames take `work` ms, on a `hz` display, with a graphics card that needs `gpu` ms. */
function paced(work, hz, gpu = 0, seconds = 4) {
  const pace = gamePerf().pacer();
  const end = seconds * 1000;
  const finished = []; // when the graphics card is done with each frame
  let frames = 0;
  let drawn = 0;
  let most = 0;
  for (let now = work(0), ready = true; now < end; ) {
    if (now - drawn >= 1000 / hz) pace.refresh((drawn = now));
    if (ready) finished.push(Math.max(now, finished.at(-1) ?? 0) + gpu);
    const waiting = finished.filter((at) => at > now).length;
    most = Math.max(most, waiting);
    ready = pace.done(now, waiting) === "go";
    if (ready) frames++;
    now += ready ? work(frames) : 1;
  }
  return { fps: frames / seconds, most };
}

test("the display's refresh rate is no limit", () => {
  for (const hz of [60, 120, 144]) {
    assert.ok(paced(() => 3, hz).fps > 320, `${hz} Hz`); // 333 at most
    assert.ok(paced(() => 18, hz).fps > 52, `${hz} Hz`); // 55.6
  }
});

test("frames don't pile up at a slow graphics card", () => {
  const { fps, most } = paced(() => 3, 60, 20);
  assert.ok(fps > 46 && fps < 52, String(fps)); // its own 50
  assert.ok(most <= 2, String(most));
});

test("a page nobody sees draws nothing; an overdue one lets the browser draw", () => {
  const pace = gamePerf().pacer();
  pace.refresh(1000);
  assert.equal(pace.done(1005, 0), "go");
  assert.equal(pace.done(1030, 0), "late");
  assert.equal(pace.done(1031, 0), "go"); // it was given the chance
  assert.equal(pace.done(1400, 0), "wait");
  pace.refresh(1500);
  assert.equal(pace.done(1501, 0), "go");
});

test("what holds a game back", () => {
  const { bottleneck } = gamePerf();
  const at60 = { refresh: 16.7 };
  assert.equal(bottleneck({ ...at60, frame: 16.9, cpu: 15, gpu: 15 }), "none");
  assert.equal(bottleneck({ ...at60, frame: 40, cpu: 10, gpu: 37 }), "gpu");
  assert.equal(bottleneck({ ...at60, frame: 40, cpu: 38, gpu: 9 }), "cpu");
  assert.equal(bottleneck({ ...at60, frame: 40, cpu: 5, gpu: null }), "gpu");
  assert.equal(bottleneck({ ...at60, frame: 40, cpu: 15, gpu: 15 }), "mixed");
  assert.equal(bottleneck({ ...at60, frame: 40, cpu: 38, gpu: 9, heap: 0.95 }), "memory");
  assert.equal(bottleneck({ ...at60, frame: null }), null);
});

test("the display's refresh rate, through busy moments; the browser's Energy Saver", () => {
  const { display, bottleneck } = gamePerf();
  const at = (hz, busy = 0) => {
    const it = display();
    for (let i = 0; i < 640; i++) it.gap(1000 / hz + (i > 320 ? busy : 0));
    return it;
  };
  assert.equal(Math.round(1000 / at(144).refresh), 144);
  assert.equal(Math.round(1000 / at(60, 180).refresh), 60);
  assert.equal(at(60).saver, false);
  const saving = at(30);
  assert.equal(saving.saver, true);
  assert.equal(bottleneck({ frame: 33.3, refresh: saving.refresh, saver: true, cpu: 6, gpu: 8 }), "saver");
  assert.equal(bottleneck({ frame: 33.3, refresh: saving.refresh, saver: true, cpu: 6, gpu: 32 }), "gpu");
});

test("the simulated graphics card's load follows what frames cost without it", () => {
  const { extraWork } = gamePerf();
  const exact = extraWork(true);
  exact.cost(5);
  assert.equal(exact.ms(4), 15);
  // An estimate includes the load: it settles on the frames in between, not on its own work.
  const guess = extraWork(false);
  const loads = [];
  for (let i = 0; i < 1000; i++) {
    const load = guess.ms(3);
    loads.push(load);
    guess.cost(10 + load);
  }
  assert.ok(loads.slice(10).every((ms) => ms === 0 || ms === 20), String(new Set(loads).size));
  assert.ok(loads.filter((ms) => ms === 0).length < 50);
});

test("modes: full resolution on ordinary screens, and never more than the screen has", () => {
  assert.equal(ratioFor("quality", 4e6, 2, true), 2);
  assert.equal(ratioFor("balanced", CHROMEBOOK, 1, true), 1); // a Chromebook's own resolution
  assert.equal(ratioFor("balanced", 1920 * 960, 1, false), 1);
  assert.ok(ratioFor("balanced", 1512 * 800, 2, false) < 2); // a high-density screen
  const fast = ratioFor("performance", CHROMEBOOK, 1, true);
  assert.ok(fast < 0.85 && fast > 0.75);
  assert.ok(floorFor("performance", fast) > 0.55);
  assert.equal(floorFor("quality", 2), 2);
  assert.equal(ratioFor("balanced", 0, 1.5, true), 1.5); // not laid out yet
});

test("the resolution goes down in small steps, only for the graphics card, not below the floor", () => {
  const min = floorFor("balanced", 1);
  const used = play(tuner({ start: 1, min, max: 1 }), (r) => 45 / (r * r), 20, 1);
  assert.ok(used[0] >= 0.85);
  assert.ok(45 / used.at(-1) ** 2 >= 50);
  assert.equal(play(tuner({ start: 1, min, max: 1 }), (r) => 10 / (r * r), 20, 1).at(-1), min);
  assert.ok(play(tuner({ start: 1, min, max: 1 }), () => 20, 20, 1, "cpu").every((ratio) => ratio === 1));
  assert.ok(play(tuner({ start: 1, min, max: 1 }), () => 58, 20, 1).every((ratio) => ratio === 1));
});

test("sharpness given up for nothing is taken back, and it doesn't bounce", () => {
  const used = play(tuner({ start: 1, min: 0.6, max: 1 }), () => 20, 12, 1);
  assert.ok(used[0] < 1);
  assert.ok(used.slice(1).every((ratio) => ratio === 1));
  let heavy = true;
  const tune = tuner({ start: 1, min: 0.6, max: 1 });
  const fps = (r) => Math.min(60, (heavy ? 30 : 200) / (r * r));
  const low = play(tune, fps, 10, 1).at(-1);
  heavy = false;
  assert.equal(play(tune, fps, 40, low).at(-1), 1);
  const edge = play(tuner({ start: 1, min: 0.6, max: 1 }), (r) => (r > 0.8 ? 40 : 60), 60, 1);
  const changes = edge.slice(20).filter((ratio, i) => ratio !== edge[i + 19]).length;
  assert.ok(changes <= 6, `${changes} changes`);
});

test("the player's address; old names of the modes", () => {
  assert.equal(playerUrl("1", { ratio: 1, dpr: 1 }), "https://play.roblox.com/games/start?placeId=1&framePacing=auto");
  assert.equal(playerUrl("1", { ratio: 0.75, dpr: 1.5, renderer: "webgl" }), "https://play.roblox.com/games/start?placeId=1&renderScale=0.50&renderer=webgl&framePacing=auto");
  assert.deepEqual(["quality", "sharp", "auto", "fast", undefined].map(qualityOr), ["quality", "quality", "balanced", "performance", "balanced"]);
});

test("what counts as a weak computer", () => {
  assert.equal(isWeak({ userAgent: "Mozilla/5.0 (X11; CrOS x86_64 16000.0.0)", hardwareConcurrency: 8, deviceMemory: 8 }), true);
  assert.equal(isWeak({ userAgent: "Windows NT 10.0", hardwareConcurrency: 4, deviceMemory: 8 }), true);
  assert.equal(isWeak({ userAgent: "Windows NT 10.0", hardwareConcurrency: 12, deviceMemory: 8 }), false);
});

test("the panel's numbers: average by time, and what counts as trouble", () => {
  const steady = summary(Array(300).fill(1000 / 60));
  assert.ok(Math.abs(steady.avg - 60) < 0.01 && Math.abs(steady.low - 60) < 0.01);
  assert.equal(trouble(steady), null);
  const spiky = summary([...Array(297).fill(1000 / 60), 200, 200, 200]);
  assert.ok(spiky.avg < 56 && spiky.low < 6);
  assert.equal(trouble({ fps: 60, avg: 58, low: 5 }), "Stuttering");
  assert.equal(trouble({ fps: 20, avg: 20, low: 19 }), "Very slow");
  assert.equal(summary([]).fps, 0);
});

test("the simulator keeps to sane limits, and a test's result adds up", () => {
  const sim = checked({ profile: "nope", cpu: 99, gpu: "x", memory: 100, mbps: -5 });
  assert.deepEqual([sim.profile, sim.cpu, sim.gpu, sim.memory, sim.mbps], ["off", 10, 1, 512, 0]);
  for (const [id, profile] of Object.entries(PROFILES)) assert.equal(checked({ ...profile, profile: id }).cpu, profile.cpu);
  const stats = { frames: [20, 20, 20], cpu: 5, gpu: null, draws: 100, width: 10, height: 5, bound: "gpu" };
  const result = measured([stats, { ...stats, bound: "none" }, stats]);
  assert.equal(Math.round(result.fps), 50);
  assert.deepEqual([result.cpu, result.gpu, result.bound, result.size], [5, null, "gpu", "10 × 5"]);
  assert.equal(measured([]), null);
});

test("the simulated network really delays and limits what's loaded", async () => {
  const { overSlowNetwork, simulate, memoryLimit } = await import("../src/client/slow-network.js");
  const ask = async () => ({ status: 200, statusText: "", headers: [], body: new Blob([new Uint8Array(250_000)]).stream() });
  const took = async () => {
    const at = performance.now();
    const res = await overSlowNetwork(ask);
    const { byteLength } = await new Response(res.body).arrayBuffer();
    assert.equal(byteLength, 250_000);
    return performance.now() - at;
  };
  const answer = await ask();
  assert.equal(await overSlowNetwork(async () => answer), answer); // not simulating: passed on untouched
  simulate({ latency: 100, mbps: 10, memory: 1024 });
  const slow = await took(); // 100 ms, then 2 Mbit at 10 Mbps
  assert.ok(slow > 270, `${slow} ms`);
  assert.equal(memoryLimit(), 1024);
  simulate({});
  assert.equal(memoryLimit(), 0);
});

test("what runs in Roblox's pages is valid, self-contained script", async () => {
  const { guestSource } = await import("../public/assets/js/stomp-guest.js");
  const { pre, post } = guestSource("_mark", "_stash");
  for (const source of [pre, post]) assert.doesNotThrow(() => new Function("stomp", source));
  assert.doesNotMatch(pre + post, /\bimport\b/);
});

test("the engine is compiled from an address, by a worker, or as the loader asked if that fails", async () => {
  const { engineRoute, engineWorkerRoute, engineUrl } = await import("../src/server/roblox-engine.mjs");
  const headers = {};
  let script = "";
  const out = { set: (all) => Object.assign(headers, all), type: () => ({ send: (text) => (script = text) }) };
  engineWorkerRoute({}, out);
  assert.equal(headers["Cross-Origin-Embedder-Policy"], "credentialless"); // the isolated player can't start it otherwise

  const version = "version-789e0daa5a2f4cb9";
  const run = async (answers) => {
    const asked = [];
    const sent = [];
    const scope = { onmessage: null };
    const fetchIt = async (url) => {
      asked.push(url);
      const type = answers[asked.length - 1];
      if (!type) throw new TypeError("Failed to fetch");
      return new Response("", { headers: { "content-type": type } });
    };
    new Function("scope", "fetch", "WebAssembly", "postMessage", script.replace("onmessage =", "scope.onmessage ="))(scope, fetchIt, { compileStreaming: async () => "module" }, (m) => sent.push(m));
    await scope.onmessage({ data: version });
    return { asked, sent };
  };
  assert.deepEqual(await run(["application/wasm"]), { asked: [engineUrl(version)], sent: [{ started: true }, { module: "module" }] });
  const blocked = await run(["text/html", "application/wasm"]); // a filter's page
  assert.deepEqual(blocked.asked, [engineUrl(version), `/v1/api/roblox-engine/${version}`]);
  assert.equal(blocked.sent.at(-1).module, "module");
  assert.match((await run([])).sent[0].error, /Failed to fetch/);

  // The server passes on that one file and nothing else.
  for (const bad of ["version-../../x", "latest", ""]) {
    let status = 0;
    engineRoute({ request: () => assert.fail("asked") })({ params: { version: bad }, headers: {} }, { status: (n) => ((status = n), { end() {} }) });
    assert.equal(status, 404);
  }
});
