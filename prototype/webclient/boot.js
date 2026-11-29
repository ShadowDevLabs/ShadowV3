(async () => {
  const status = document.getElementById("status");
  try {
    if (!crossOriginIsolated) throw Error("Cross-origin isolation is required");
    const response = await fetch("/WebClient.fsindex.txt");
    if (!response.ok) throw Error("Asset index unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const checkpoint = new Error("Asset index loaded");
    let assets;
    const options = {
      wasmMemory: new WebAssembly.Memory({ initial: 32768, maximum: 32768, shared: true }),
      canvas: document.getElementById("canvas"),
      encoder: new TextEncoder(),
      decoder: new TextDecoder(),
      mainScriptUrlOrBlob: "/WebClient.js",
      locateFile: name => "/" + name,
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
})();
