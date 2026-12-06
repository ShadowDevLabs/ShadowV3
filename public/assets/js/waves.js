// New tab/home background. Drawing happens in waves-worker.js on an OffscreenCanvas so it never slows
// the page down (matters on Chromebooks). This side hands over the canvas, size and colours.
const canvas = document.querySelector(".bg-dots canvas");

if (canvas?.transferControlToOffscreen) {
  const worker = new Worker("/assets/js/waves-worker.js");
  const offscreen = canvas.transferControlToOffscreen();
  const colors = () => {
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue("--accent").trim() || "#3b82f6";
    return { accent, light: css.getPropertyValue("--accent-light").trim() || accent };
  };
  // A custom wallpaper or Background animation off hides the background (themes.js): no point drawing it then.
  const hidden = () => !!document.documentElement.dataset.customWallpaper || document.documentElement.dataset.bgEffect === "off";
  let sent = colors(), paused = hidden();
  worker.postMessage(
    { canvas: offscreen, still: matchMedia("(prefers-reduced-motion: reduce)").matches, paused, width: screen.width, height: screen.height, ...sent },
    [offscreen],
  );
  // Sized once from the screen and stretched by CSS: resizing a transferred canvas blanks it, which made
  // window/split-view resizing flash. The waves are drawn relative to the canvas size, so nothing distorts.
  // A theme change swaps the root's class (or its inline variables, for a custom theme).
  new MutationObserver(() => {
    const now = colors();
    if (now.accent !== sent.accent || now.light !== sent.light) worker.postMessage((sent = now));
    if (hidden() !== paused) worker.postMessage({ paused: (paused = hidden()) });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-custom-wallpaper", "data-bg-effect"] });
}
