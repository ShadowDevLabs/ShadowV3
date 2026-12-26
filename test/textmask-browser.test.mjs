// Real-browser regression test. Run with SHADOW_TEST_CHROMIUM=/path/to/chromium npm test.
// HUMAN's press-and-hold (Roblox sign-in) replaces every property of its challenge iframe with a
// recording getter and fails the visit when anything reads one. Masking must never read them.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const textmask = readFileSync(new URL("../public/assets/js/textmask.js", import.meta.url));
const page = `<!doctype html><body><p id="text">Visible text 123</p><div id="box"></div><script type="module">
  import { maskDocument } from "/textmask.js";
  const reads = new Set();
  const frame = document.createElement("iframe");
  document.getElementById("box").appendChild(frame);
  for (let p = Object.getPrototypeOf(frame); p; p = Object.getPrototypeOf(p)) {
    for (const key of Object.getOwnPropertyNames(p)) {
      if (key === "constructor" || Object.hasOwn(frame, key)) continue;
      Object.defineProperty(frame, key, { get() { reads.add(key); }, set() { reads.add(key); } });
    }
  }
  maskDocument(window);
  setTimeout(() => console.log("TEXTMASK_RESULT " + JSON.stringify({
    reads: [...reads],
    masked: /[\\uEFC0-\\uEFFD]/.test(document.getElementById("text").textContent),
  })), 1800);
</script>`;

test("text masking never reads a page element's own properties", { skip: !process.env.SHADOW_TEST_CHROMIUM, timeout: 30000 }, async (t) => {
  const server = createServer((req, res) => {
    if (req.url === "/textmask.js") res.writeHead(200, { "content-type": "text/javascript" }).end(textmask);
    else res.writeHead(200, { "content-type": "text/html" }).end(page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const profile = mkdtempSync(join(tmpdir(), "shadow-textmask-"));
  const chrome = spawn(process.env.SHADOW_TEST_CHROMIUM, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  t.after(() => {
    chrome.kill();
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  });
  // CDP over the pipe: one null-terminated JSON message each way.
  let id = 0, buffer = "";
  const pending = new Map();
  let onEvent = () => {};
  chrome.stdio[4].on("data", (data) => {
    buffer += data;
    for (let end; (end = buffer.indexOf("\0")) >= 0; buffer = buffer.slice(end + 1)) {
      const message = JSON.parse(buffer.slice(0, end));
      if (message.id) pending.get(message.id)?.(message.result);
      else onEvent(message);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve) => {
    pending.set(++id, resolve);
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const result = new Promise((resolve) => {
    onEvent = (message) => {
      const text = message.method === "Runtime.consoleAPICalled" && message.params.args[0]?.value;
      if (typeof text === "string" && text.startsWith("TEXTMASK_RESULT ")) resolve(JSON.parse(text.slice(16)));
    };
  });
  await send("Runtime.enable", {}, sessionId);
  await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
  assert.deepEqual(await result, { reads: [], masked: true });
});
