// Real-browser regression test. Run with SHADOW_TEST_CHROMIUM=/path/to/chromium npm test.
// HUMAN's (PerimeterX) "Press and hold" challenge on Roblox's login page writes its UI into several
// about:blank iframes with document.open()/document.write(). Per spec that gives each child the
// address of the document that called open(), so a proxy that decodes the child's real address can
// mis-resolve it (STomp threw "Outside directory" here, fixed in Fracital/powerMouse 12cf4e8). The
// same synthetic page runs natively and through the patched Scramjet runtime and must report the
// same URLs, relative-URL resolution and errors. No Roblox or HUMAN services are used.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { patchRuntime } from "../src/server/runtime-patches.mjs";

const require = createRequire(import.meta.url);
const scramjetPath = require("@mercuryworkshop/scramjet/path").scramjetPath;
const controllerPath = join(require.resolve("@mercuryworkshop/scramjet-controller"), "..");
const scriptJSON = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");

// What a written child reports about itself. Its origin is replaced with "O" so the native run
// (127.0.0.1) and the proxied one (fixture.test) compare equal.
const probe = `
  const O=parent.location.origin,n=s=>typeof s==='string'?s.split(O).join('O'):s,r={};
  const errors=[];window.addEventListener('error',e=>errors.push(String(e.message)));
  const t=(k,f)=>{try{r[k]=n(f())}catch(e){r[k]='throws '+e.name}};
  t('href',()=>location.href);t('url',()=>document.URL);t('base',()=>document.baseURI);
  t('origin',()=>location.origin);t('pathname',()=>location['pathname']);
  t('computedHref',()=>window['location']['href']);
  t('anchor',()=>{const a=document.createElement('a');a.href='rel/x.png?q=1';return a.href});
  t('img',()=>{const i=new Image();i.src='/abs.png';return i.src});
  t('newURL',()=>new URL('y',document.baseURI).href);
  t('parentHref',()=>parent['location'].href);t('topHref',()=>top.location.href);
  t('sameParent',()=>parent===window.parent&&parent.document===window.parent['document']);
  t('referrer',()=>document.referrer);t('cookie',()=>document.cookie.includes('pxMarker=1'));
  t('nested',()=>{const f=document.createElement('iframe');document.body.appendChild(f);const d=f.contentDocument;d.open();d.write('<p>');d.close();return f.contentWindow.location.href});
  r.errors=errors;
`;

function documents() {
  const parent = `<!doctype html><body><script>
    (async () => {
      const O=location.origin,n=s=>typeof s==='string'?s.split(O).join('O'):s;
      document.cookie='pxMarker=1; Path=/';
      history.replaceState(null,'','/login?ReturnUrl=%2Fhome');
      const results={},probe=${scriptJSON(probe)};
      window.report=(k,v)=>{results[k]=v};
      // Five children like HUMAN's, written three ways.
      for(let i=0;i<5;i++){
        const f=document.createElement('iframe');f.style.display='none';document.body.appendChild(f);
        const d=f.contentDocument;
        if(i===0){d.open();d.write('<!doctype html><body><scr'+'ipt>'+probe+'parent.report("open'+i+'",r)</scr'+'ipt>');d.close();}
        else if(i===1){d.write('<body><scr'+'ipt>'+probe+'parent.report("write'+i+'",r)</scr'+'ipt>');d.close();}
        else{d.open('text/html','replace');d.writeln('<html><head></head><body>');d.writeln('<scr'+'ipt>'+probe+'parent.report("open'+i+'",r)</scr'+'ipt>');d.close();}
        results['fromParent'+i]=n(f.contentWindow.location.href);
        results['docURLFromParent'+i]=n(f.contentDocument.URL);
      }
      await new Promise(r=>setTimeout(r,300));
      console.log('DOCWRITE_RESULT '+JSON.stringify(results));
    })().catch(error=>console.log('DOCWRITE_ERROR '+error.stack));
  </script>`;
  return { "/start": { body: parent }, "/login": { body: parent } };
}

const SW = `importScripts('/controller/controller.sw.js');self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if($scramjetController.shouldRoute(e))e.respondWith($scramjetController.route(e))});`;

// CDP's pipe transport avoids a browser automation dependency and listening debug port.
function connectChrome(executablePath, profile) {
  const child = spawn(executablePath, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let sequence = 0, buffer = "", diagnostics = "";
  const pending = new Map(), listeners = new Set();
  child.stderr.on("data", data => { diagnostics = (diagnostics + data).slice(-4000); });
  child.on("error", error => { for (const entry of pending.values()) entry.reject(error); });
  child.on("exit", () => { for (const entry of pending.values()) entry.reject(new Error(`Chromium exited: ${diagnostics}`)); });
  child.stdio[4].on("data", data => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));buffer = buffer.slice(end + 1);
      if (message.id) {
        const entry = pending.get(message.id);pending.delete(message.id);
        if (message.error) entry?.reject(new Error(JSON.stringify(message.error)));
        else entry?.resolve(message.result);
      } else for (const listener of listeners) listener(message);
    }
  });
  return {
    child, listeners,
    send(method, params = {}, sessionId) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
      });
    },
  };
}

test("document.open()/write() into about:blank children matches Chromium (HUMAN challenge frames)", { skip: !process.env.SHADOW_TEST_CHROMIUM, timeout: 30000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), "shadow-docwrite-test-"));
  const chrome = connectChrome(process.env.SHADOW_TEST_CHROMIUM, profile);
  t.after(async () => {
    if (chrome.child.exitCode === null) {
      const exited = new Promise(resolve => chrome.child.once("exit", resolve));
      chrome.child.kill("SIGKILL");await exited;
    }
    // Chrome's helpers can outlive it for a moment: let go of its pipes, and of the profile if it's still busy.
    for (const stream of chrome.child.stdio) stream?.destroy?.();
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  });
  const server = createServer((request, response) => {
    const path = request.url.split("?")[0];
    try {
      if (path === "/proxy") {
        const payloads = documents();
        response.setHeader("content-type", "text/html");
        return response.end(`<iframe id="guest"></iframe><script src="/scramjet/scramjet.js"></script><script src="/controller/controller.api.js"></script><script>
          (async()=>{
            await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
            if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));
            const payloads=${scriptJSON(payloads)};
            const transport={init:async()=>{},request:async url=>{const r=payloads[url.pathname];if(!r)return {status:404,statusText:'Not Found',headers:[],body:new Blob([]).stream()};return {status:200,statusText:'OK',headers:[['content-type','text/html']],body:new Blob([r.body]).stream()}},connect:()=>{throw new Error('no websockets')},meta:()=>({})};
            const controller=new $scramjetController.Controller({serviceworker:navigator.serviceWorker.controller,transport});await controller.wait();controller.createFrame(document.getElementById('guest')).go('https://www.fixture.test/start');
          })().catch(e=>console.log('DOCWRITE_ERROR '+e.stack));
        </script>`);
      }
      if (path === "/sw.js") {
        response.setHeader("content-type", "application/javascript");
        return response.end(SW);
      }
      if (path.startsWith("/controller/") || path.startsWith("/scramjet/")) {
        const name = path.split("/").pop();
        const body = readFileSync(join(path.startsWith("/controller/") ? controllerPath : scramjetPath, name));
        response.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : "application/javascript");
        return response.end(name.endsWith(".js") ? patchRuntime(path, body.toString()) : body);
      }
      const resource = documents()[path];
      if (!resource) return response.writeHead(404).end();
      response.setHeader("content-type", "text/html");
      response.end(resource.body);
    } catch (error) { response.writeHead(500).end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  async function run(path) {
    const { browserContextId } = await chrome.send("Target.createBrowserContext");
    const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
    await chrome.send("Runtime.enable", {}, sessionId);
    let listener, timer;
    const result = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`No docwrite result for ${path}`)), 15000);
      listener = message => {
        if (message.sessionId !== sessionId) return;
        if (message.method === "Runtime.exceptionThrown") console.error(path, "exception:", message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
        if (message.method !== "Runtime.consoleAPICalled") return;
        const text = message.params.args[0]?.value;
        if (text?.startsWith("DOCWRITE_RESULT ")) resolve(JSON.parse(text.slice(16)));
        else if (text?.startsWith("DOCWRITE_ERROR ")) reject(new Error(text));
      };
      chrome.listeners.add(listener);
    });
    try {
      await chrome.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}${path}` }, sessionId);
      return await result;
    } finally {
      clearTimeout(timer);chrome.listeners.delete(listener);
      await chrome.send("Target.disposeBrowserContext", { browserContextId });
    }
  }

  const native = await run("/start");
  const proxied = await run("/proxy");
  if (process.env.SHADOW_DOCWRITE_DUMP) console.log(JSON.stringify({ native, proxied }, null, 1));
  assert.equal(Object.keys(native).length, 15, "native baseline reported every child");
  assert.deepEqual(proxied, native, "patched Scramjet runtime matches Chromium");
});
