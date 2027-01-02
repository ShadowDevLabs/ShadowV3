// Roblox's engine, compiled so that the browser keeps the code (public/assets/js/stomp-guest.js
// keepCompiled):
//   /v1/api/roblox-engine.js        the worker that compiles it, for the player's page
//   /v1/api/roblox-engine/:version  the file, for browsers whose network blocks Roblox's CDN
import { get } from "node:https";

export const engineUrl = (version) => `https://setup.rbxcdn.com/webclient/${version}-RobloxWebClient/WebClient.wasm.br`;

// Chrome keeps compiled code only for an answer from the very address that was asked for, so nothing may
// stand in between: no proxy, no service worker's answer.
const WORKER = `onmessage = async ({ data: version }) => {
  const ask = async (url, wait) => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), wait); // for the answer to start
    const file = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: stop.signal });
    clearTimeout(timer);
    if (!file.ok || file.headers.get("content-type") !== "application/wasm") throw new Error("HTTP " + file.status);
    return file;
  };
  try {
    const file = await ask(${JSON.stringify(engineUrl("$"))}.replace("$", version), 4000).catch(() => ask("/v1/api/roblox-engine/" + version, 9000));
    const module = WebAssembly.compileStreaming(file);
    postMessage({ started: true });
    postMessage({ module: await module });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};`;

/** GET /v1/api/roblox-engine.js. Isolated like the page that starts it, or the browser wouldn't let it. */
export function engineWorkerRoute(_req, res) {
  res.set({ "Cache-Control": "no-cache", "Cross-Origin-Embedder-Policy": "credentialless", "Cross-Origin-Resource-Policy": "same-origin" });
  res.type("text/javascript").send(WORKER);
}

/** GET /v1/api/roblox-engine/:version. Passed on as it comes, compressed. */
export function engineRoute({ request = get } = {}) {
  return (req, res) => {
    const { version } = req.params;
    if (!/^version-[0-9a-f]{8,40}$/.test(version) || !["same-origin", undefined].includes(req.headers["sec-fetch-site"])) return res.status(404).end();
    const failed = () => (res.headersSent ? res.destroy() : res.set("Cache-Control", "no-store").status(502).end());
    const upstream = request(engineUrl(version), { headers: { "accept-encoding": "br" }, timeout: 20_000 }, (file) => {
      if (file.statusCode !== 200 || file.headers["content-type"] !== "application/wasm") {
        file.resume();
        return failed();
      }
      res.set({ "Content-Type": "application/wasm", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
      for (const name of ["content-encoding", "content-length", "last-modified", "etag"]) if (file.headers[name]) res.set(name, file.headers[name]);
      file.on("error", failed);
      file.pipe(res);
    });
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", failed);
    res.on("close", () => upstream.destroy());
  };
}
