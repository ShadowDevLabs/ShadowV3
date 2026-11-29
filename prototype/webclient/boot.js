async function checkEngine() {
  const status = document.getElementById("status");
  try {
    if (!crossOriginIsolated) throw Error("Cross-origin isolation is required");
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/webclient/WebClient.js";
      script.onload = resolve;
      script.onerror = () => reject(Error("Engine JavaScript unavailable"));
      document.head.append(script);
    });
    const response = await fetch("/webclient/WebClient.fsindex.txt");
    if (!response.ok) throw Error("Asset index unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const checkpoint = new Error("Asset index loaded");
    let assets;
    const options = {
      wasmMemory: new WebAssembly.Memory({ initial: 32768, maximum: 32768, shared: true }),
      canvas: document.getElementById("canvas"),
      encoder: new TextEncoder(),
      decoder: new TextDecoder(),
      mainScriptUrlOrBlob: "/webclient/WebClient.js",
      locateFile: name => "/webclient/" + name,
      onRuntimeInitialized() {
        const loadIndex = options.cwrap("rbx_fs_load_index", "number", ["number", "number"]);
        const ptr = options._malloc(bytes.length);
        if (!ptr) throw Error("Asset index allocation failed");
        try {
          options.HEAPU8.set(bytes, ptr);
          assets = loadIndex(ptr, bytes.length);
        } finally {
          options._free(ptr);
        }
        if (assets < 1) throw Error("Engine rejected the asset index");
        // This probe ends before the official player's authenticated launch stage.
        throw checkpoint;
      },
    };
    try { await createWebClient(options); }
    catch (err) { if (err !== checkpoint) throw err; }
    if (!assets) throw Error("Runtime exited before initialization");
    status.textContent = "Runtime initialized. " + assets + " assets indexed.";
  } catch (err) {
    status.textContent = "Startup failed: " + err.message;
    console.error(err);
  }
}

const check = document.getElementById("check");
check.addEventListener("click", () => {
  if (!crossOriginIsolated && parent !== window) {
    window.open("/?player=roblox&url=shadow%3A%2F%2Froblox&check=1", "_blank", "noopener");
    return;
  }
  check.disabled = true;
  document.getElementById("status").textContent = "Initializing engine…";
  checkEngine();
});

if (parent !== window && parent.tabs?.load) {
  const form = document.querySelector("form");
  form.hidden = false;
  if (crossOriginIsolated && new URLSearchParams(parent.location.search).get("check") === "1") check.click();
  form.addEventListener("submit", event => {
    event.preventDefault();
    const url = new URL("https://play.roblox.com/games/start");
    url.searchParams.set("placeId", form.querySelector("input").value);
    if (crossOriginIsolated) parent.tabs.load(url.href);
    else window.open("/?player=roblox&url=" + encodeURIComponent(url.href), "_blank", "noopener");
  });
} else {
  check.click();
}
