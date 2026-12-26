// The proxy runtime's files by their well-known URL: Scramjet, its controller, the transports,
// eruda and our bundles (scripts/build.mjs). index.js serves them (at seeded paths with
// obfuscation on); the shadow-ops single-file build packs them.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

export function runtimeFiles(publicPath) {
  const { scramjetPath } = require("@mercuryworkshop/scramjet/path");
  // These packages only export ".", so resolve the entry file and take its directory (dist/).
  const controllerPath = dirname(require.resolve("@mercuryworkshop/scramjet-controller"));
  const epoxyPath = dirname(require.resolve("@mercuryworkshop/epoxy-transport"));
  const libcurlPath = dirname(require.resolve("@mercuryworkshop/libcurl-transport"));
  const erudaPath = dirname(require.resolve("eruda"));
  return {
    paths: { scramjetPath, controllerPath, epoxyPath, libcurlPath, erudaPath },
    runtime: new Map([
      ["/scramjet/scramjet.js", join(scramjetPath, "scramjet.js")],
      ["/scramjet/scramjet.wasm", join(scramjetPath, "scramjet.wasm")],
      ["/controller/controller.api.js", join(controllerPath, "controller.api.js")],
      ["/controller/controller.inject.js", join(controllerPath, "controller.inject.js")],
      ["/controller/controller.sw.js", join(controllerPath, "controller.sw.js")],
      ["/epoxy/index.mjs", join(epoxyPath, "index.mjs")],
      ["/libcurl/index.mjs", join(libcurlPath, "index.mjs")],
      ["/eruda/eruda.js", join(erudaPath, "eruda.js")],
      ["/dist/shadow-proxy.js", join(publicPath, "dist", "shadow-proxy.js")],
      ["/dist/sapphire-sw-router.js", join(publicPath, "dist", "sapphire-sw-router.js")],
      ["/dist/markdown.js", join(publicPath, "dist", "markdown.js")],
    ]),
  };
}
