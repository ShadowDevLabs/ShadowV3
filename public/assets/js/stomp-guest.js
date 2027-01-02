// Shadow's part inside Roblox pages that run in a process of their own: the web player, and the
// roblox.com pages in roblox-isolate.js. The shell can't reach into those (stomp-engine.js realmBridge
// does, for the others), so what it needs happens in the page and comes over a MessagePort.
//
// The functions below travel as text and run there: each is self-contained, and nothing of it stays
// where the page can find it.
import { robloxSite } from "./roblox-site.js";
import { playerTuning } from "./roblox-player.js";
import { gamePerf } from "./game-perf.js";

/** Before STomp's hooks: a port to the shell, made and kept with the browser's own functions. */
function before(stomp, mark) {
  const w = stomp.window;
  const { port1, port2 } = new w.MessageChannel();
  const post = w.MessagePort.prototype.postMessage;
  const it = {
    send: (message) => Reflect.apply(post, port1, [message]),
    receive: null,
    early: [],
    raf: w.requestAnimationFrame.bind(w),
    now: w.performance.now.bind(w.performance),
    Worker: w.Worker,
  };
  port1.addEventListener("message", ({ data }) => (it.receive ? it.receive(data) : it.early.push(data)));
  port1.start();
  w.parent.postMessage({ [mark]: stomp.url }, w.location.origin, [port2]);
  return it;
}

/** After them, before the page's first script. */
function after(stomp, it, site, tuning, perf) {
  const w = stomp.window;
  const isPlayer = stomp.origin === "https://play.roblox.com";
  let panicKey = null;
  let player = null;

  // Shadow's shortcuts (tabs.js handleKey), and nothing else that's typed.
  const SHORTCUT = /^(?:[tnwrsbjvdgpmkfil0-9=+\-_[\]]|Enter|ArrowLeft|ArrowRight|PageUp|PageDown)$/i;
  w.addEventListener(
    "keydown",
    (e) => {
      const el = e.target;
      const typing = el && (/^(input|textarea|select)$/i.test(el.tagName || "") || el.isContentEditable);
      const panic = panicKey && e.key === panicKey && (isPlayer || !typing);
      if (!panic && !(e.altKey && !e.ctrlKey && !e.metaKey && SHORTCUT.test(e.key))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      it.send({ key: { key: e.key, code: e.code, altKey: e.altKey, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey } });
    },
    true,
  );
  w.addEventListener("mousedown", () => it.send({ pressed: true }), true);

  if (!isPlayer) {
    w.addEventListener("beforeunload", () => it.send({ leaving: true }));
    site.hookRobloxSite(w, { pageUrl: () => String(w.document.URL), play: (placeId) => it.send({ play: placeId }) });
    w.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button !== 0 || !(e.ctrlKey || e.metaKey)) return;
      const href = e.target?.closest?.("a[href]")?.href;
      if (!/^https?:/i.test(href ?? "")) return;
      e.preventDefault();
      it.send({ open: href });
    });
  } else {
    keepCompiled();
    player = watchPlayer();
  }

  // Zoom and find in page, which the shell does itself in pages it can reach.
  let zoom = 1;
  const applyZoom = () => w.document.body && (w.document.body.style.zoom = zoom === 1 ? "" : String(zoom));
  w.document.addEventListener("DOMContentLoaded", applyZoom);
  let found = { text: "", at: 0 };
  function find({ text, back }) {
    const needle = text.toLowerCase();
    const count = needle ? w.document.body.innerText.toLowerCase().split(needle).length - 1 : 0;
    if (text !== found.text) {
      found = { text, at: 0 };
      w.getSelection().removeAllRanges();
    }
    const hit = count > 0 && w.find(text, false, back, true);
    found.at = hit ? ((found.at - 1 + (back ? -1 : 1) + count) % count) + 1 : 0;
    it.send({ found: `${found.at}/${hit ? count : 0}` });
  }

  /**
   * The engine, compiled so that the browser can keep the result. Chrome compiles WebAssembly roughly
   * at first and properly while it runs, and keeps the good code for the next visit, but only for an
   * answer that came from an address. Roblox's loader wraps the download in a Response of its own, so
   * each launch started over with slow code. A worker of Shadow's compiles the same file from an address
   * instead (src/server/roblox-engine.mjs; this page's own policy lets it load from nowhere else).
   * Anything unexpected: as the loader asked.
   */
  function keepCompiled() {
    const assembly = w.WebAssembly;
    const own = assembly.compileStreaming;
    if (!own) return;
    assembly.compileStreaming = async function compileStreaming(source) {
      const given = await source;
      const version = /^https:\/\/setup\.rbxcdn\.com\/webclient\/(version-[0-9a-f]+)-RobloxWebClient$/.exec(w.__wasmLoaderContext?.engineBase)?.[1];
      const module = !given?.url && version && (await compiled(version, () => given.body?.cancel().catch(() => {})).catch((error) => void w.console.warn("[shadow] the browser can't keep this engine compiled:", error)));
      if (module) return module;
      if (given.bodyUsed || given.body?.locked) throw new w.WebAssembly.CompileError("The engine's download stopped");
      return Reflect.apply(own, assembly, [given]);
    };
  }

  /** The engine from Shadow's worker. `started`: its download has begun. The worker stays: the browser keeps the code through it. */
  function compiled(version, started) {
    return new Promise((resolve, reject) => {
      const worker = (it.compiler = new it.Worker("/v1/api/roblox-engine.js"));
      const fail = (why) => (worker.terminate(), reject(why));
      const timer = w.setTimeout(fail, 15000, "no answer");
      worker.onerror = (e) => fail(e.message || "no worker");
      worker.onmessageerror = () => fail("not handed over");
      worker.onmessage = ({ data }) => {
        w.clearTimeout(timer);
        if (data.started) started();
        else if (data.module) resolve(data.module);
        else fail(data.error);
      };
      worker.postMessage(version);
    });
  }

  /**
   * The player: frames follow each other by Shadow's rule (game-perf.js pacer), at a resolution that follows
   * the mode and the frame rate, slowed down if a weaker computer is being simulated, and measured.
   * Returns what takes the shell's messages.
   */
  function watchPlayer() {
    let graphics = null; // { mode, adapt, weak }; null until the shell says
    let sim = { cpu: 1, gpu: 1, resolution: 1 };
    let watched = false; // the stats panel is open, or a test runs

    // --- the engine's frames
    const pace = perf.pacer();
    const counter = perf.drawCounter(w);
    const load = perf.gpuLoad(w);
    let pacing = null; // the engine's own pacing state, once it's there
    let asked = 1; // refreshes per frame it would use
    let clock = null; // the graphics card's (WebGL)
    let queue = null; // WebGPU's
    let line = null; // frames the graphics card still has to do
    let api = "";
    let shownAt = 0;
    let doneAt = 0; // when the frame that's waiting to be shown was done
    let wake = null; // ends the engine's rest

    // ms each: since the last report, and since the last judgement
    const fresh = () => ({ frames: [], cpu: [], gpu: [], draws: 0 });
    let report = fresh();
    let span = { at: 0, ...fresh() };
    const add = (what, ms) => (span[what].push(ms), watched && report[what].push(ms));

    const own = w.GPUAdapter?.prototype.requestDevice;
    if (own)
      w.GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await Reflect.apply(own, this, args);
        queue = device.queue;
        return device;
      };

    const ours = () => !!pacing;

    function shown(now) {
      if (shownAt && now - shownAt < 5000) add("frames", now - shownAt);
      shownAt = now;
      doneAt = 0;
      if (watched || sim.gpu > 1 || graphics?.adapt) clock?.begin();
    }

    /** The engine finished a frame; it waits until that's shown. */
    let extra = null;
    function done(now) {
      doneAt = now;
      line?.add();
      if (shownAt) add("cpu", now - shownAt);
      if (clock) {
        clock.end();
        for (const ms of clock.read()) {
          add("gpu", ms);
          extra?.cost(ms);
        }
      } else if (queue && !sampling && (watched || graphics?.adapt || sim.gpu > 1)) {
        sampling = true;
        queue.onSubmittedWorkDone().then(
          () => {
            const ms = it.now() - now;
            add("gpu", ms);
            extra?.cost(ms);
            sampling = false;
          },
          () => (sampling = false),
        );
      }
      if (sim.gpu > 1) load.add((extra ??= perf.extraWork(!!clock?.measured)).ms(sim.gpu));
    }
    let sampling = false;

    const engine = () => (typeof w.Module?.getEffectiveDevicePixelRatio === "function" && typeof w.Module.applyPendingResize === "function" ? w.Module : null);

    /** Takes over once the engine has set itself up. */
    let hooked = false;
    function hook() {
      const module = w.Module;
      if (!hooked && typeof module?._main_loop_iteration === "function") {
        hooked = true;
        const iterate = module._main_loop_iteration;
        const rest = (ms) => new Promise((resolve) => w.setTimeout(resolve, ms));
        // What the game server sent meanwhile goes in before the engine's next turn. The engine takes
        // one piece per stream at a time, each a wait in line behind a turn of its loop, which on a slow
        // computer is a whole frame: other players' moves then showed a frame late. Until nothing more
        // waits, or for 4 ms.
        const turn = new MessageChannel();
        let heard = null;
        turn.port1.onmessage = () => heard();
        const others = () => new Promise((resolve) => ((heard = resolve), turn.port2.postMessage(0)));
        async function hear(net) {
          if (!net?.conns?.size || typeof net.drainPendingCallbacks !== "function") return;
          const until = it.now() + 4;
          do {
            await others();
            if (!net.pendingCallbacks?.length) return;
            await net.drainPendingCallbacks();
          } while (it.now() < until);
        }
        // The engine looks this up every time. It means to run the loop up to 1000 times a second, but
        // its waits of under a millisecond are none at all: 10,000 times, a whole core spent asking
        // whether its threads are done, or the display ready. Those waits are rests now, and the core
        // the threads' (a fifth off a frame's time where there are few).
        module._main_loop_iteration = async function () {
          await hear(module.__rbxWasmRna);
          const started = it.now();
          await iterate();
          if (!pacing?.frameReady) return shownAt && it.now() - started < 0.5 ? rest(1) : undefined;
          if (!doneAt) {
            // (All of the frame, so also what this thread waited for the engine's others, which a slower
            // processor would slow as much.)
            if (sim.cpu > 1 && shownAt) perf.spend(it.now() - shownAt, sim.cpu, it.now);
            done(it.now());
          }
          if (!ours()) return;
          const next = pace.done(it.now(), line?.waiting ?? 0);
          if (next === "go") return void pacing.swap(it.now());
          // (Not longer: the loop also serves sound and the connection.)
          await (next === "wait" && !line?.waiting ? rest(4) : Promise.race([rest(1), new Promise((resolve) => (wake = resolve))]));
          wake = null;
        };
      }
      if (!pacing && module?.rbxFramePacing) {
        pacing = module.rbxFramePacing;
        asked = pacing.rafsPerSwap;
        // The engine's own callback shows a frame after this many refreshes: never, while ours does.
        Object.defineProperty(pacing, "rafsPerSwap", { configurable: true, get: () => (ours() ? Infinity : asked), set: (n) => (asked = n) });
        const swap = pacing.swap;
        pacing.swap = (now) => {
          swap(now);
          shown(it.now());
        };
      }
      if (!api && pacing?.swapCount && canvas()) {
        if (queue) {
          api = "WebGPU";
          line = perf.backlog({ queue });
        } else {
          const gl = canvas().getContext("webgl2");
          if (gl) {
            api = "WebGL";
            clock = perf.gpuClock(gl, it.now);
            line = perf.backlog({ gl });
          }
        }
      }
    }

    // --- the resolution
    let tune = null;
    let ratio = 0; // ours, once it's set
    let resize = false;
    let settling = true;
    let bound = null;
    // (Found by what they are, not by id: Shadow's own ids are renamed in served scripts.)
    const canvas = () => w.document.getElementsByTagName("canvas")[0];
    const area = () => (canvas()?.clientWidth || 0) * (canvas()?.clientHeight || 0);
    const overlay = ["loading", "overlay"].join("-");
    const loading = () => !api || !!w.document.querySelector(`[id="${overlay}"]`)?.checkVisibility({ opacityProperty: true, visibilityProperty: true });

    /** Draws `to` pixels per CSS pixel from the next frame on. The engine asks for both of these itself. */
    function draw(to) {
      const module = engine();
      const c = canvas();
      if (!module || !c) return;
      if (!ratio) {
        const applyPendingResize = module.applyPendingResize;
        module.getEffectiveDevicePixelRatio = () => ratio;
        module.applyPendingResize = () => {
          const own = applyPendingResize();
          if (!resize) return own;
          resize = false;
          c.width = Math.round(c.clientWidth * ratio);
          c.height = Math.round(c.clientHeight * ratio);
          return true;
        };
      }
      ratio = to;
      resize = true;
      try {
        module.update_pixel_ratio?.(to);
      } catch {}
    }

    /** Takes up the mode once the engine is there. */
    function settle() {
      const module = engine();
      const size = area();
      if (!graphics || tune || !module || !size) return;
      const { mode, weak, adapt } = graphics;
      const dpr = w.devicePixelRatio || 1;
      const to = tuning.ratioFor(mode, size, dpr, weak) * sim.resolution;
      if (Math.abs(to / module.getEffectiveDevicePixelRatio() - 1) > 0.02) draw(to);
      const min = tuning.floorFor(mode, to);
      tune = adapt && min < to ? tuning.tuner({ start: to, min, max: to }) : null;
      tune ??= () => to;
      span = { at: it.now(), ...fresh() };
    }

    // --- every refresh of the display
    let last = 0;
    const display = perf.display();
    let reported = 0;
    let heap = null;

    function tick(at) {
      it.raf(tick);
      const now = it.now();
      hook();
      clock?.poll();
      pace.refresh(now);
      wake?.();
      if (last) display.gap(at - last); // (`at` is the display's clock, not this thread's)
      last = at;
      settle();
      if (now - span.at > 3000) judge(now);
      if (watched && now - reported > 500) send(now);
    }

    function judge(now) {
      const { frames, cpu, gpu } = span;
      const took = perf.mean(frames);
      const memory = w.performance.memory;
      heap = memory ? memory.usedJSHeapSize : null;
      bound = perf.bottleneck({ frame: took, refresh: display.refresh, saver: display.saver, cpu: perf.mean(cpu), gpu: perf.mean(gpu), heap: memory ? heap / memory.jsHeapSizeLimit : 0 });
      // (Not while it loads, nor the first seconds after: a game's world streams in then. Nor after a
      // pause, such as a hidden tab.)
      const was = settling;
      settling = loading() || now - span.at > 6000;
      if (took && tune && !settling && !was) {
        const before = ratio || engine()?.getEffectiveDevicePixelRatio();
        const to = tune({ fps: 1000 / took, hz: 1000 / display.refresh, bound });
        if (Math.abs(to / before - 1) > 0.005) draw(to);
      }
      span = { at: now, ...fresh() };
    }

    function send(now) {
      reported = now;
      const c = canvas();
      const { frames, cpu, gpu } = report;
      it.send({
        stats: {
          frames,
          cpu: perf.mean(cpu),
          gpu: perf.mean(gpu),
          gpuMeasured: !!clock?.measured,
          draws: frames.length ? Math.round(counter.count / frames.length) : null,
          refresh: display.refresh,
          heap: w.performance.memory?.usedJSHeapSize ?? heap,
          reserved: w.Module?.HEAPU8?.length ?? null,
          width: c?.width ?? 0,
          height: c?.height ?? 0,
          full: Math.round((c?.clientWidth ?? 0) * (w.devicePixelRatio || 1)),
          api,
          bound,
          loading: loading(),
        },
      });
      counter.count = 0;
      report = fresh();
    }

    // Another size (fullscreen, split view) is another number of pixels: fitted again once it holds still.
    let resized = 0;
    w.addEventListener("resize", () => {
      w.clearTimeout(resized);
      resized = w.setTimeout(() => (tune = null), 500);
    });
    it.raf(tick);

    return (message) => {
      if ("watch" in message) {
        watched = !!message.watch;
        counter.toggle(watched);
        counter.count = 0;
        report = fresh();
      }
      if (message.graphics) {
        graphics = message.graphics;
        tune = null;
      }
      if (message.sim) {
        if (message.sim.gpu === 1 && sim.gpu > 1) {
          load.stop();
          extra = null;
        }
        if (message.sim.resolution !== sim.resolution) tune = null;
        sim = message.sim;
      }
    };
  }

  it.receive = (message) => {
    if ("panicKey" in message) panicKey = message.panicKey;
    if (message.zoom && !isPlayer) {
      zoom = message.zoom;
      applyZoom();
    }
    if (message.find && !isPlayer) find(message.find);
    player?.(message);
  };
  for (const message of it.early.splice(0)) it.receive(message);
}

/**
 * The text for STomp's two hooks, run where the shell is out of reach. `mark`: the name the port
 * arrives under; `stash`: where the page's realm keeps it between the two, under a one-off name.
 */
export function guestSource(mark, stash) {
  const s = JSON.stringify(stash);
  return {
    pre: `if(stomp.isTop&&stomp.kind==="document"&&/^https:\\/\\/(?:www|play)\\.roblox\\.com$/.test(stomp.origin))stomp.window[${s}]=(${before})(stomp,${JSON.stringify(mark)});`,
    post: `var g=stomp.window[${s}];if(g){delete stomp.window[${s}];(${after})(stomp,g,(${robloxSite})(),(${playerTuning})(),(${gamePerf})())}`,
  };
}
