// What Shadow does for a game's frame rate, and how it measures and slows games down for testing.
// Used in the Roblox player's page (stomp-guest.js) and by Shadow's own test scene (bench-scene.js).
//
// One self-contained function: its text also goes into the player's page, where nothing outside it exists.
export function gamePerf() {
  /**
   * When a finished frame is handed over and the next one begun: at once, however fast the display is.
   * Only two things hold it: the display hasn't drawn for a while (the page is hidden, nobody would see
   * it), or the graphics card is still at the two frames before (more in line would only add delay
   * between a key and what it does). `late` is a pause of a moment when the browser's own drawing is
   * overdue: a loop that never lets go would keep the frames off the screen.
   *
   * Roblox's web player has its own rule, which this replaces: it aims for 60 FPS whatever the display
   * does, and after two late frames in a second holds the next second to 30, 20 or 15.
   */
  function pacer() {
    let drawn = 0; // when the browser last drew
    let paused = false;
    return {
      refresh: (now) => ((drawn = now), (paused = false)),
      /** "go", "late" (ask again in a moment) or "wait". `waiting`: frames the graphics card has to do. */
      done(now, waiting) {
        if (now - drawn > 250 || waiting >= 2) return "wait";
        if (now - drawn > 20 && !paused) return (paused = true), "late";
        return "go";
      },
    };
  }

  /** How many frames the graphics card hasn't finished: of a WebGL context, or a WebGPU queue. */
  function backlog({ gl, queue }) {
    let syncs = [];
    let sent = 0;
    return {
      /** All of a frame's work is sent. */
      add() {
        if (gl) {
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          if (sync) syncs.push(sync);
          gl.flush();
          return;
        }
        sent++;
        const end = () => sent--;
        queue.onSubmittedWorkDone().then(end, end);
      },
      get waiting() {
        if (!gl) return sent;
        while (syncs.length && gl.clientWaitSync(syncs[0], 0, 0) !== gl.TIMEOUT_EXPIRED) gl.deleteSync(syncs.shift());
        return syncs.length;
      },
    };
  }

  /**
   * The time between the display's refreshes, from the gaps between animation frames. Busy moments only
   * make gaps longer, so it's the shortest usual gap of the last while. `saver`: every gap is twice a
   * 60 Hz display's, which is the browser saving energy (Chrome does on battery), not the game.
   */
  function display() {
    let gaps = [];
    let usual = [];
    const it = {
      refresh: 1000 / 60,
      saver: false,
      gap(ms) {
        if (ms < 1 || gaps.push(ms) < 32) return;
        gaps.sort((a, b) => a - b);
        it.saver = gaps[2] > 30 && gaps[28] < 37;
        usual.push(gaps[8]);
        if (usual.length > 30) usual.shift();
        it.refresh = Math.min(1000 / 48, Math.max(1000 / 500, Math.min(...usual)));
        gaps = [];
      },
    };
    return it;
  }

  /**
   * What holds the frame rate back. `frame` and `refresh`: ms between frames, and between refreshes;
   * `cpu` and `gpu`: ms of work per frame, null if unknown; `heap`: share of the memory limit in use;
   * `saver`: display()'s.
   */
  function bottleneck({ frame, refresh, cpu, gpu, heap = 0, saver = false }) {
    if (!frame) return null;
    if (heap > 0.9) return "memory";
    if (saver && Math.max(cpu ?? 0, gpu ?? 0) < 25) return "saver";
    if (frame <= refresh * 1.15) return "none";
    if (gpu != null && gpu >= frame * 0.6 && gpu >= (cpu ?? 0)) return "gpu";
    if (cpu != null && cpu >= frame * 0.6) return "cpu";
    // Neither fills the frame: what's left is waiting, which for a page is mostly for the graphics card.
    return gpu == null && cpu != null ? "gpu" : "mixed";
  }

  /** A slower processor: after `ms` of work, this thread stays busy until it took `factor` times as long. */
  function spend(ms, factor, now) {
    const until = now() + Math.min(ms * (factor - 1), 500);
    while (now() < until);
  }

  /** A weaker graphics card: real work for it, in a context of its own, next to every frame. */
  function gpuLoad(w) {
    const SIZE = 256;
    let gl = null;
    let rounds = null;
    let perRound = 0; // ms
    let pending = [];
    function start() {
      gl = new w.OffscreenCanvas(SIZE, SIZE).getContext("webgl2", { powerPreference: "high-performance" });
      if (!gl) return;
      const program = gl.createProgram();
      for (const [type, text] of [
        [gl.VERTEX_SHADER, "#version 300 es\nvoid main(){gl_Position=vec4(vec2[3](vec2(-1,-1),vec2(3,-1),vec2(-1,3))[gl_VertexID],0,1);}"],
        [gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;uniform int rounds;out vec4 o;void main(){vec2 v=gl_FragCoord.xy*.01;for(int i=0;i<rounds;i++)v=vec2(sin(v.y*1.7+v.x),cos(v.x*1.3-v.y));o=vec4(v,0,1);}"],
      ]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      gl.useProgram(program);
      rounds = gl.getUniformLocation(program, "rounds");
      // How long a round takes here: more of them until it can be told from the clock.
      const pixel = new Uint8Array(4);
      draw(1);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      for (let n = 16; ; n *= 2) {
        const at = w.performance.now();
        draw(n);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const took = w.performance.now() - at;
        if (took > 12 || n >= 65536) return void (perRound = Math.max(took, 0.1) / n);
      }
    }
    function draw(n) {
      gl.uniform1i(rounds, n);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return {
      /** About `ms` more of graphics work. Nothing while earlier work is still waiting: it's at its limit then. */
      add(ms) {
        if (!gl) start();
        if (!gl || ms <= 0) return;
        pending = pending.filter((sync) => gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED || void gl.deleteSync(sync));
        if (pending.length > 2) return;
        draw(Math.max(1, Math.round(Math.min(ms, 120) / perRound)));
        pending.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
        gl.flush();
      },
      stop() {
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
        gl = null;
        pending = [];
      },
    };
  }

  /** What WebGL frames cost the graphics card: by its own clock, or estimated where the browser doesn't offer that. */
  function gpuClock(gl, now) {
    const TIME_ELAPSED = 0x88bf;
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (!ext) {
      // From when a frame's commands are all sent to when they're seen to be done.
      let sent = null;
      let times = [];
      const poll = () => {
        if (!sent || gl.clientWaitSync(sent.sync, 0, 0) === gl.TIMEOUT_EXPIRED) return;
        gl.deleteSync(sent.sync);
        times.push(now() - sent.at);
        sent = null;
      };
      return {
        measured: false,
        poll,
        begin() {},
        end() {
          poll();
          if (sent) return;
          sent = { sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), at: now() };
          gl.flush();
        },
        read: () => times.splice(0),
      };
    }
    const own = gl.beginQuery;
    let running = null;
    let waiting = [];
    let off = false;
    // Only one such query can run at a time: if the game starts one, it has the clock to itself.
    gl.beginQuery = function (target, query) {
      if (target === TIME_ELAPSED) {
        end();
        off = true;
      }
      return own.call(gl, target, query);
    };
    function end() {
      if (!running) return;
      gl.endQuery(TIME_ELAPSED);
      waiting.push(running);
      running = null;
    }
    return {
      measured: true,
      poll() {},
      begin() {
        if (off || running || waiting.length > 3) return;
        running = gl.createQuery();
        own.call(gl, TIME_ELAPSED, running);
      },
      end,
      /** ms of the frames measured since the last call. */
      read() {
        const done = waiting.filter((q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE));
        waiting = waiting.filter((q) => !done.includes(q));
        const times = gl.getParameter(ext.GPU_DISJOINT_EXT) ? [] : done.map((q) => gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        done.forEach((q) => gl.deleteQuery(q));
        return times;
      },
    };
  }

  /**
   * How much extra graphics work makes a frame take `factor` times as long: from what the last frames
   * cost without it. The card's own clock tells that all along; an estimate would include the extra
   * work, so that stops for a few frames now and then to look again.
   */
  function extraWork(measured) {
    let costs = [];
    let n = 0;
    const resting = () => !measured && n % 240 < 8;
    return {
      cost(ms) {
        if (!measured && !(n % 240 > 2 && n % 240 < 10)) return; // (its frame began a little earlier)
        costs.push(ms);
        if (costs.length > 7) costs.shift();
      },
      ms(factor) {
        const rest = resting();
        n++;
        if (rest || !costs.length) return 0;
        return [...costs].sort((a, b) => a - b)[costs.length >> 1] * (factor - 1);
      },
    };
  }

  /** Counts draw calls while on; the page's own functions are back in place while off. */
  function drawCounter(w) {
    const DRAWS = [
      [w.WebGL2RenderingContext, ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]],
      [w.GPURenderPassEncoder, ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]],
      [w.GPURenderBundleEncoder, ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]],
    ];
    let undo = null;
    const it = {
      count: 0,
      toggle(on) {
        if (on === !!undo) return;
        if (!on) {
          undo.forEach((put) => put());
          undo = null;
          return;
        }
        undo = [];
        for (const [type, names] of DRAWS)
          for (const name of type ? names : []) {
            const proto = type.prototype;
            const own = proto[name];
            if (!own) continue;
            proto[name] = function (...args) {
              it.count++;
              return Reflect.apply(own, this, args);
            };
            undo.push(() => (proto[name] = own));
          }
      },
    };
    return it;
  }

  const mean = (list) => (list.length ? list.reduce((sum, n) => sum + n, 0) / list.length : null);
  return { pacer, backlog, display, bottleneck, spend, gpuLoad, extraWork, gpuClock, drawCounter, mean };
}
