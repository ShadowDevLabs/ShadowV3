// How Roblox's web player runs in Shadow: how sharp it draws, with which graphics API, and how that
// follows the computer it's on.
//
// The player takes the starting values from its own launch options (renderScale, renderer). After that
// the part of Shadow in its page (stomp-guest.js) changes the resolution live. Shadows, lighting,
// textures and effects are Roblox's engine's own business: it has its own automatic quality, and
// nothing here turns any of it down.

export const QUALITY_KEY = "roblox-quality";
export const RENDERER_KEY = "roblox-renderer";
export const ADAPT_KEY = "roblox-adapt"; // false: the resolution stays where the mode puts it
export const QUALITIES = [
  ["quality", "Quality"],
  ["balanced", "Balanced"],
  ["performance", "Performance"],
];

/**
 * The resolution rules. One self-contained function: its text also goes into the player's page
 * (stomp-guest.js), where nothing outside it exists.
 */
export function playerTuning() {
  // Most pixels to start with, on a weak computer and on any other, and how far down (per side) from
  // there the automatic adjustment may go.
  const MODES = {
    quality: { pixels: Infinity, weak: Infinity, floor: 1 },
    balanced: { pixels: 2_100_000, weak: 950_000, floor: 0.8 },
    performance: { pixels: 1_200_000, weak: 600_000, floor: 0.7 },
  };
  const of = (mode) => MODES[mode] ?? MODES.balanced;

  /** Canvas pixels per CSS pixel for a player of `area` CSS pixels on a `dpr` screen. */
  function ratioFor(mode, area, dpr, weak) {
    const budget = weak ? of(mode).weak : of(mode).pixels;
    return area > 0 ? Math.min(dpr, Math.sqrt(budget / area)) : dpr;
  }

  /**
   * The automatic adjustment. step({ fps, hz, bound }) after each few seconds of play gives the ratio to
   * use from now on. Goes down in small steps, only while the graphics card is what holds the game
   * back, and only as long as that helps (sharpness given up for nothing is taken back); up again once
   * there's room.
   */
  function tuner({ start, min, max }) {
    let ratio = start;
    let trial = null; // the last change, judged at the next step
    let wait = 0; // steps before going down again, after it didn't help
    let smooth = 0;
    let patience = 4; // smooth steps before going up
    return ({ fps, hz = 60, bound = "gpu" }) => {
      const goal = Math.min(hz, 60);
      if (trial) {
        const { from, was, up } = trial;
        trial = null;
        if (up && fps < goal * 0.85) {
          patience *= 2;
          return (ratio = from);
        }
        if (!up && fps < was * 1.04) {
          wait = 15;
          return (ratio = from);
        }
      }
      if (wait) wait--;
      smooth = fps >= goal * 0.94 ? smooth + 1 : 0;
      if (fps < goal * 0.85 && bound === "gpu" && !wait && ratio > min * 1.02) {
        trial = { from: ratio, was: fps };
        ratio = Math.max(min, ratio * Math.min(0.95, Math.max(0.85, Math.sqrt(fps / goal))));
      } else if (smooth >= patience && ratio < max * 0.98) {
        smooth = 0;
        trial = { from: ratio, was: fps, up: true };
        ratio = Math.min(max, ratio * 1.1);
      }
      return ratio;
    };
  }

  const floorFor = (mode, start) => start * of(mode).floor;
  return { ratioFor, tuner, floorFor };
}

const RENAMED = { sharp: "quality", auto: "balanced", fast: "performance" }; // the names before
export const qualityOr = (mode) => (QUALITIES.some(([id]) => id === mode) ? mode : (RENAMED[mode] ?? "balanced"));

/** A computer that needs help running a 3D game: a Chromebook, or few cores or little memory. */
export function isWeak({ userAgent = "", hardwareConcurrency = 8, deviceMemory = 8 } = navigator) {
  return /\bCrOS\b/.test(userAgent) || hardwareConcurrency <= 4 || deviceMemory <= 4;
}

/** This one: also weak if it draws without a graphics card. */
export const weakHere = () => isWeak() || graphicsCard().software;

/** Whether the player's WebGPU mode starts here (it stops with an error where it doesn't, instead of using WebGL). */
let webgpu;
export function webGpuWorks(gpu = navigator.gpu) {
  return (webgpu ??= Promise.resolve(gpu?.requestAdapter({ powerPreference: "high-performance" })).then(
    (adapter) => !!adapter && (adapter.features.has("texture-compression-bc") || adapter.features.has("texture-compression-etc2")),
    () => false,
  ));
}

/** {name, software} of the graphics card WebGL draws with. `software`: there's none, the processor draws. */
let card;
export function graphicsCard() {
  if (card) return card;
  card = { name: "", software: false };
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return (card = { name: "No WebGL 2", software: true });
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    card = { name: name.replace(/^ANGLE \((.*)\)$/, "$1"), software: /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name) };
  } catch {}
  return card;
}

/** The player's address for a place, drawing at `ratio` of a `dpr` screen, with `renderer` if one is set. */
export function playerUrl(placeId, { ratio, dpr, renderer = null }) {
  const url = new URL("https://play.roblox.com/games/start");
  url.searchParams.set("placeId", placeId);
  if (ratio < dpr * 0.98) url.searchParams.set("renderScale", (ratio / dpr).toFixed(2));
  if (renderer) url.searchParams.set("renderer", renderer);
  url.searchParams.set("framePacing", "auto"); // the engine's pacing that Shadow's takes over (game-perf.js)
  return url.href;
}
