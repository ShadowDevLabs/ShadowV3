// The test scene of the performance tests (perf-lab.js): the same blocks, camera path and light every
// run, so two runs differ only by what was changed between them. Every block is a draw call of its
// own, twice (once for its shadow), as in most Roblox games.
import { h } from "./ui.js";
import { gamePerf } from "./game-perf.js";
import { playerTuning } from "./roblox-player.js";

export const SCENES = { bench: { blocks: 500, detail: 3 }, heavy: { blocks: 2200, detail: 7 } };

const SCENE_VS = `#version 300 es
in vec3 at;in vec3 up;uniform mat4 view,light;uniform vec4 place;uniform float turn;out vec3 n,p;out vec4 s;
void main(){float c=cos(turn),d=sin(turn);mat3 r=mat3(c,0,-d,0,1,0,d,0,c);p=r*(at*place.w)+place.xyz;n=r*up;s=light*vec4(p,1);gl_Position=view*vec4(p,1);}`;
const SCENE_FS = `#version 300 es
precision highp float;precision highp sampler2DShadow;in vec3 n,p;in vec4 s;uniform sampler2DShadow map;uniform vec3 color,eye;uniform int detail;out vec4 o;
float noise(vec3 q){vec3 i=floor(q),f=fract(q);f=f*f*(3.-2.*f);
#define H(a) fract(sin(dot(i+a,vec3(127.1,311.7,74.7)))*43758.5453)
return mix(mix(mix(H(vec3(0,0,0)),H(vec3(1,0,0)),f.x),mix(H(vec3(0,1,0)),H(vec3(1,1,0)),f.x),f.y),mix(mix(H(vec3(0,0,1)),H(vec3(1,0,1)),f.x),mix(H(vec3(0,1,1)),H(vec3(1,1,1)),f.x),f.y),f.z);}
void main(){vec3 N=normalize(n),L=normalize(vec3(.5,.8,.3)),V=normalize(eye-p);float g=0.,a=.5;vec3 q=p*1.7;for(int i=0;i<detail;i++){g+=a*noise(q);q*=2.1;a*=.5;}
vec3 c=s.xyz/s.w*.5+.5;float lit=0.;for(int x=-1;x<2;x++)for(int y=-1;y<2;y++)lit+=texture(map,vec3(c.xy+vec2(x,y)/1024.,c.z-.003));lit/=9.;
float d=max(dot(N,L),0.)*lit,k=pow(max(dot(N,normalize(L+V)),0.),40.)*lit;vec3 b=color*(.7+.5*g);o=vec4(mix(b*(.28+d)+k*.35,vec3(.55,.7,.9),smoothstep(25.,75.,distance(eye,p))),1);}`;
const SHADOW_VS = `#version 300 es
in vec3 at;uniform mat4 light;uniform vec4 place;uniform float turn;void main(){float c=cos(turn),d=sin(turn);gl_Position=light*vec4(mat3(c,0,-d,0,1,0,d,0,c)*(at*place.w)+place.xyz,1);}`;

const times = (a, b) => {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
};
const norm = (v) => v.map((x) => x / Math.hypot(...v));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function lookAt(eye, to) {
  const z = norm(eye.map((x, i) => x - to[i]));
  const x = norm(cross([0, 1, 0], z));
  const y = cross(z, x);
  return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
}
const perspective = (f, aspect, near, far) => [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
const ortho = (r, near, far) => [1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, 2 / (near - far), 0, 0, 0, (far + near) / (near - far), 1];

/** Opens the scene over the page. `mode`: the graphics mode; `sim`: the simulated hardware. */
export function openScene(name, { mode, sim, weak, label, onstats, onstop }) {
  const { blocks, detail } = SCENES[name];
  const perf = gamePerf();
  const canvas = h("canvas", { class: "bench-canvas" });
  const status = h("span", {}, label);
  const el = h("section", { class: "bench", "aria-label": "Performance test" }, canvas, h("div", { class: "bench-bar" }, status, h("button", { type: "button", onclick: () => onstop() }, "Stop test")));
  document.body.append(el);
  const gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "high-performance" });
  const close = () => el.remove();
  if (!gl) return close(), null;

  const program = (vs, fs) => {
    const it = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(it, shader);
    }
    gl.bindAttribLocation(it, 0, "at");
    gl.bindAttribLocation(it, 1, "up");
    gl.linkProgram(it);
    if (!gl.getProgramParameter(it, gl.LINK_STATUS)) throw new Error(`test scene: ${gl.getProgramInfoLog(it)}`);
    return new Proxy({}, { get: (at, key) => (key === "it" ? it : (at[key] ??= gl.getUniformLocation(it, key))) });
  };
  const scene = program(SCENE_VS, SCENE_FS);
  const shadow = program(SHADOW_VS, "#version 300 es\nprecision lowp float;void main(){}");

  const points = [];
  for (const [n, u, v] of [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]]])
    for (const side of [1, -1])
      for (const [a, b] of side > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] : [[-1, -1], [1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]])
        points.push(...n.map((x, i) => x * side + a * u[i] + b * v[i]), ...n.map((x) => x * side));
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
  for (const i of [0, 1]) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
  }
  const map = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, map);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 1024, 1024);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const buffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, map, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);

  // The same numbers every time (mulberry32).
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const things = Array.from({ length: blocks }, () => ({ x: random() * 60 - 30, z: random() * 60 - 30, y: random() * 9, size: 0.35 + random() * 0.9, turn: random() * 6, speed: random() * 2 - 1, color: [0.3 + random() * 0.7, 0.3 + random() * 0.7, 0.3 + random() * 0.7] }));

  const tuning = playerTuning();
  const dpr = devicePixelRatio || 1;
  const ratio = tuning.ratioFor(mode, el.clientWidth * el.clientHeight, dpr, weak) * sim.resolution;
  canvas.width = Math.round(el.clientWidth * ratio);
  canvas.height = Math.round(el.clientHeight * ratio);

  const counter = perf.drawCounter(window);
  counter.toggle(true);
  const clock = perf.gpuClock(gl, () => performance.now());
  const load = perf.gpuLoad(window);
  const now = () => performance.now();
  const started = now();
  let last = 0;
  let reported = started;
  const extra = perf.extraWork(clock.measured);
  let open = true;
  const display = perf.display();
  let fresh = { frames: [], cpu: [], gpu: [] };
  const light = times(ortho(45, 1, 120), lookAt([25, 40, 15], [0, 0, 0]));

  // One frame after the other, like a game's (game-perf.js pacer): not held to the display's refreshes.
  const pace = perf.pacer();
  const line = perf.backlog({ gl });
  const turn = new MessageChannel();
  const again = () => turn.port2.postMessage(0);
  turn.port1.onmessage = () => {
    if (!open) return;
    if (pace.done(now(), line.waiting) !== "go") return void setTimeout(again, 1);
    frame(now());
    line.add();
    again();
  };
  let drawn = 0;
  function drew(at) {
    if (!open) return;
    requestAnimationFrame(drew);
    pace.refresh(now());
    if (drawn) display.gap(at - drawn);
    drawn = at;
  }

  function frame(at) {
    const begun = now();
    if (last) fresh.frames.push(at - last);
    last = at;
    const t = (begun - started) / 1000; // by the clock, not by frames: a slow run sees the same path
    clock.poll();
    clock.begin();
    for (const it of things) {
      it.now = it.turn + it.speed * t;
      it.high = it.y + Math.sin(t * 1.3 + it.turn) * 0.8;
    }
    const pass = (use) => {
      gl.uniform4f(use.place, 0, -41.5, 0, 40);
      gl.uniform1f(use.turn, 0);
      if (use === scene) gl.uniform3f(use.color, 0.35, 0.6, 0.35);
      gl.drawArrays(gl.TRIANGLES, 0, 36);
      for (const it of things) {
        gl.uniform4f(use.place, it.x, it.high, it.z, it.size);
        gl.uniform1f(use.turn, it.now);
        if (use === scene) gl.uniform3fv(use.color, it.color);
        gl.drawArrays(gl.TRIANGLES, 0, 36);
      }
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.viewport(0, 0, 1024, 1024);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shadow.it);
    gl.uniformMatrix4fv(shadow.light, false, light);
    pass(shadow);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.55, 0.7, 0.9, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(scene.it);
    const round = (t / 12) * Math.PI * 2;
    const eye = [Math.cos(round) * 24, 9 + Math.sin(round * 2) * 4, Math.sin(round) * 24];
    gl.uniformMatrix4fv(scene.view, false, times(perspective(1.3, canvas.width / canvas.height, 0.3, 120), lookAt(eye, [0, 2, 0])));
    gl.uniformMatrix4fv(scene.light, false, light);
    gl.uniform3fv(scene.eye, eye);
    gl.uniform1i(scene.detail, detail);
    pass(scene);
    clock.end();
    for (const ms of clock.read()) {
      fresh.gpu.push(ms);
      extra.cost(ms);
    }
    if (sim.cpu > 1) perf.spend(now() - begun, sim.cpu, now);
    fresh.cpu.push(now() - begun);
    if (sim.gpu > 1) load.add(extra.ms(sim.gpu));
    if (at - reported > 500) {
      reported = at;
      const { frames, cpu, gpu } = fresh;
      fresh = { frames: [], cpu: [], gpu: [] };
      const own = { cpu: perf.mean(cpu), gpu: perf.mean(gpu) };
      const memory = performance.memory;
      const { refresh, saver } = display;
      onstats({
        frames,
        ...own,
        gpuMeasured: clock.measured,
        draws: frames.length ? Math.round(counter.count / frames.length) : null,
        refresh,
        heap: memory?.usedJSHeapSize ?? null,
        reserved: null,
        width: canvas.width,
        height: canvas.height,
        full: Math.round(el.clientWidth * dpr),
        api: "WebGL",
        bound: perf.bottleneck({ frame: perf.mean(frames), refresh, saver, ...own }),
        loading: false,
      });
      counter.count = 0;
    }
  }
  requestAnimationFrame(drew);
  again();
  return {
    say: (text) => (status.textContent = text),
    close() {
      open = false;
      counter.toggle(false);
      load.stop();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      close();
    },
  };
}
