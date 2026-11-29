// Run: node prototype/webclient/serve.mjs /path/to/matching/engine/files
import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const engine = process.argv[2];
if (!engine) throw Error("Pass the directory containing WebClient.js, WebClient.wasm and WebClient.fsindex.txt");
const local = fileURLToPath(new URL(".", import.meta.url));
const files = new Map();
for (const [name, type] of [["WebClient.js", "text/javascript"], ["WebClient.wasm", "application/wasm"], ["WebClient.fsindex.txt", "text/plain"]]) {
  const path = join(resolve(engine), name);
  if (!(await stat(path)).isFile()) throw Error("Missing file: " + path);
  files.set("/webclient/" + name, { path, type });
}
files.set("/", { path: join(local, "index.html"), type: "text/html" });
files.set("/webclient/boot.js", { path: join(local, "boot.js"), type: "text/javascript" });
const server = http.createServer(async (req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  const file = files.get(req.url);
  if (!file || req.method !== "GET") return res.writeHead(404).end();
  res.setHeader("Content-Type", file.type);
  try { await pipeline(createReadStream(file.path), res); }
  catch { res.destroy(); }
});
server.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
