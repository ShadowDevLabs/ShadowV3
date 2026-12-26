import { SettingsManager } from "./settings_manager.js";

const settings = new SettingsManager();

export async function changeTheme(selectedTheme) {
  setTheme(selectedTheme);
  if (parent !== window) parent.changeTheme(selectedTheme);
  await settings.set("theme", selectedTheme);
  localStorage.setItem("theme", selectedTheme);
}

function setRootVars(variables) {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(variables)) {
    root.style.setProperty(key, value);
  }
}

function clearRootVars(variableKeys) {
  const root = document.documentElement;
  variableKeys.forEach(key => root.style.removeProperty(key));
}

// Themes that were removed: anyone still on one (saved or synced) gets the default look and card.
const RETIRED_THEMES = ["redsunset", "kayspink", "operagx", "golden", "gta6"];

export async function setTheme(theme) {
  if (RETIRED_THEMES.includes(theme)) theme = "default";
  const root = document.documentElement;

  const cssVariables = {
    '--background': '',
    '--home-bg': '',
    '--primary': '',
    '--primary-dark': '',
    '--secondary': '',
    '--accent': '',
    '--accent-light': '',
    '--accent-glow': '',
    '--border': '',
    '--text': '',
    '--text-muted': '',
    '--hover-danger': '',
    '--active-tab': ''
  };

  if (theme === "custom") {
    const customTheme = JSON.parse(await settings.get("custom"));
    root.className = "custom";
    cssVariables['--background'] = customTheme.background;
    cssVariables['--home-bg'] = customTheme.homeBg;
    cssVariables['--primary'] = customTheme.primary;
    cssVariables['--primary-dark'] = customTheme.primaryDark;
    cssVariables['--secondary'] = customTheme.secondary;
    cssVariables['--accent'] = customTheme.accent;
    cssVariables['--accent-light'] = customTheme.accentLight;
    cssVariables['--accent-glow'] = customTheme.accentGlow;
    cssVariables['--border'] = customTheme.border;
    cssVariables['--text'] = customTheme.text;
    cssVariables['--text-muted'] = customTheme.textMuted;
    cssVariables['--hover-danger'] = customTheme.hoverDanger;
    cssVariables['--active-tab'] = customTheme.activeTab;
  } else {
    root.className = theme;
    clearRootVars(Object.keys(cssVariables));
  }

  setRootVars(cssVariables);
  await applyCustomizations();
}

// ---------------------------------------------------------------- customizer
// Layered on the active theme (Settings → Themes → Wallpaper & CSS):
//   theme-wallpaper  image (URL or data:) behind Shadow's pages
//   theme-css        extra CSS for the shell and internal pages
const isShell = window === window.top || !!document.getElementById("tabs-container");

export async function applyCustomizations() {
  const root = document.documentElement;
  const [wallpaper, css] = await Promise.all([settings.get("theme-wallpaper"), settings.get("theme-css")]);

  let style = document.getElementById("shadow-customizer");
  const rules = [];
  if (typeof wallpaper === "string" && wallpaper && !isShell) {
    root.style.setProperty("--home-bg", `url(${JSON.stringify(wallpaper)})`);
    rules.push(
      `body { background-image: var(--home-bg) !important; background-size: cover !important; background-position: center !important; background-attachment: fixed !important; }`,
      `.bg-dots { display: none !important; }`,
    );
    root.dataset.customWallpaper = "1";
  } else if (root.dataset.customWallpaper) {
    delete root.dataset.customWallpaper;
    if (root.className !== "custom") root.style.removeProperty("--home-bg");
  }
  if (typeof css === "string" && css.trim()) rules.push(css);
  if (rules.length === 0) return void style?.remove();
  if (!style) {
    style = document.createElement("style");
    style.id = "shadow-customizer";
    (document.head ?? root).append(style);
  }
  style.textContent = rules.join("\n");
}

// Any frame changing one of these re-applies them everywhere.
try {
  new BroadcastChannel("shadow-settings").addEventListener("message", (e) => {
    if (typeof e.data?.key === "string" && e.data.key.startsWith("theme-")) applyCustomizations();
  });
} catch {}

window.addEventListener("storage", function (e) {
  if (e.key === "theme") {
    setTheme(e.newValue);
  } else if (e.key === "custom") {
    if (localStorage.getItem("theme") === "custom") {
      setTheme("custom");
    }
  }
});

document.addEventListener("DOMContentLoaded", async () => {
  let theme = localStorage.getItem("theme") || await settings.get("theme");
  if (RETIRED_THEMES.includes(theme)) theme = "default";
  if (!theme) applyCustomizations();
  if (theme) {
    setTheme(theme);
    const themeSelector = document.getElementById("themeSelector");
    if (themeSelector) {
      themeSelector.value = theme;
    }
  }
});

function shadeColor(color, percent) {
  let R = parseInt(color.substring(1, 3), 16);
  let G = parseInt(color.substring(3, 5), 16);
  let B = parseInt(color.substring(5, 7), 16);

  R = parseInt((R * (100 + percent)) / 100);
  G = parseInt((G * (100 + percent)) / 100);
  B = parseInt((B * (100 + percent)) / 100);

  R = R < 255 ? R : 255;
  G = G < 255 ? G : 255;
  B = B < 255 ? B : 255;

  const RR = R.toString(16).padStart(2, '0');
  const GG = G.toString(16).padStart(2, '0');
  const BB = B.toString(16).padStart(2, '0');

  return `#${RR}${GG}${BB}`;
}

function hexToRgb(hex) {
  const r = parseInt(hex.substring(1, 3), 16);
  const g = parseInt(hex.substring(3, 5), 16);
  const b = parseInt(hex.substring(5, 7), 16);
  return `${r}, ${g}, ${b}`;
}


// Builds every theme variable from the four colors the Custom Theme pickers offer.
function genTheme({ bg, surface, accent, text }) {
  const rgb = (hex, a) => `rgba(${hexToRgb(hex)}, ${a})`;
  return {
    background: `linear-gradient(145deg, ${bg}, ${surface})`,
    homeBg: `linear-gradient(145deg, ${surface}, ${bg})`,
    primary: bg,
    primaryDark: shadeColor(bg, -40),
    secondary: surface,
    accent,
    accentLight: mixWhite(accent, 0.45),
    accentGlow: rgb(accent, 0.2),
    border: rgb(accent, 0.3),
    text,
    textMuted: rgb(text, 0.7),
    hoverDanger: '#f87171',
    activeTab: `linear-gradient(145deg, ${rgb(accent, 0.35)}, ${surface})`
  };
}

function mixWhite(hex, amount) {
  return "#" + [1, 3, 5].map((i) => {
    const c = parseInt(hex.substring(i, i + 2), 16);
    return Math.round(c + (255 - c) * amount).toString(16).padStart(2, "0");
  }).join("");
}

// Looked up with literal ids, so the UI obfuscation can rename them.
const PICKERS = {
  bg: () => document.getElementById("customBg"),
  surface: () => document.getElementById("customSurface"),
  accent: () => document.getElementById("customAccent"),
  text: () => document.getElementById("customText"),
};

// Start the pickers from whatever theme is showing, so a tweak begins from it.
export function fillCustomPickers() {
  const style = getComputedStyle(document.documentElement);
  const from = { bg: "--primary", surface: "--secondary", accent: "--accent", text: "--text" };
  for (const [key, find] of Object.entries(PICKERS)) {
    const value = style.getPropertyValue(from[key]).trim();
    const input = find();
    if (input && /^#[0-9a-f]{6}$/i.test(value)) input.value = value;
  }
}

export async function applyCustomTheme() {
  const colors = Object.fromEntries(Object.entries(PICKERS).map(([key, find]) => [key, find().value]));
  await settings.set("custom", JSON.stringify(genTheme(colors), null, 2));
  changeTheme("custom");
}

// ---------------------------------------------------------------- background blur
// Settings → Themes → Background blur: "auto" (default), "on" or "off". Blur behind menus,
// dialogs and the palette is the slowest thing to draw on machines without GPU compositing
// (most school Chromebooks): a keypress there took 150-280 ms to reach the screen. "auto" runs a
// short frame-rate test once a week and turns blur off where it can't keep up. Stored in
// localStorage so every page can apply it before it draws; the storage event updates open pages.
const BLUR = "shadow-blur", BLUR_AUTO = "shadow-blur-auto";
const readBlur = () => {
  try {
    return { pref: localStorage.getItem(BLUR) || "auto", auto: localStorage.getItem(BLUR_AUTO) || "" };
  } catch {
    return { pref: "auto", auto: "" };
  }
};
export function applyBlur() {
  const { pref, auto } = readBlur();
  const off = pref === "off" || (pref === "auto" && auto.startsWith("low"));
  if (off) document.documentElement.dataset.blur = "off";
  else delete document.documentElement.dataset.blur;
}
export function setBlurPreference(value) {
  try {
    localStorage.setItem(BLUR, ["auto", "on", "off"].includes(value) ? value : "auto");
  } catch {}
  applyBlur();
}
export const blurPreference = () => readBlur().pref;
/** "low", "ok" or "" (not tested yet), from the last automatic test. */
export const blurTestResult = () => readBlur().auto.split(":")[0];
applyBlur();

// Settings → Themes → Background animation: the home/new tab waves (waves.js). Same storage as blur,
// so a page hides them before it draws.
const BG_EFFECT = "shadow-bg-effect";
export const bgEffectOn = () => {
  try {
    return localStorage.getItem(BG_EFFECT) !== "off";
  } catch {
    return true;
  }
};
function applyBgEffect() {
  if (bgEffectOn()) delete document.documentElement.dataset.bgEffect;
  else document.documentElement.dataset.bgEffect = "off";
}
export function setBgEffect(on) {
  try {
    localStorage.setItem(BG_EFFECT, on ? "on" : "off");
  } catch {}
  applyBgEffect();
}
applyBgEffect();
addEventListener("storage", (e) => {
  if (e.key === BLUR || e.key === BLUR_AUTO) applyBlur();
  if (e.key === BG_EFFECT) applyBgEffect();
});

/** Median frame interval (ms) over `frames` animation frames while `el` is moved each frame. */
function frameTime(el, frames) {
  return new Promise((resolve) => {
    const gaps = [];
    let last = 0, n = 0;
    const tick = (t) => {
      if (last) gaps.push(t - last);
      last = t;
      el.style.transform = `translateX(${n % 2}px)`;
      if (++n <= frames) requestAnimationFrame(tick);
      else resolve(gaps.sort((a, b) => a - b)[gaps.length >> 1]);
    };
    requestAnimationFrame(tick);
  });
}
function softwareGpu() {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|software|basic render|microsoft basic/i.test(renderer);
  } catch {
    return false;
  }
}
/** The shell's weekly test, run in the background once the shell is idle. */
export async function testBlur({ force = false } = {}) {
  const { pref, auto } = readBlur();
  const at = Number(auto.split(":")[1] || 0);
  if (!force && (pref !== "auto" || Date.now() - at < 7 * 86_400_000)) return;
  const save = (verdict) => {
    try {
      localStorage.setItem(BLUR_AUTO, `${verdict}:${Date.now()}`);
    } catch {}
    applyBlur();
  };
  if (softwareGpu()) return save("low");
  if (document.hidden) return;
  // A nearly invisible full-window layer, first plain, then blurring what's behind it.
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:fixed;inset:0;z-index:2147483646;pointer-events:none;opacity:.02;background:transparent;contain:strict";
  document.body.append(probe);
  try {
    const plain = await frameTime(probe, 20);
    probe.style.backdropFilter = probe.style.webkitBackdropFilter = "blur(16px) saturate(1.2)";
    const blurred = await frameTime(probe, 40);
    if (document.hidden || plain > 24) return; // busy or throttled: try again another time
    save(blurred > 24 || blurred > plain * 1.6 ? "low" : "ok");
  } finally {
    probe.remove();
  }
}
