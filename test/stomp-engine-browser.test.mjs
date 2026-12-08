// Real-browser test of the STomp engine (src/server/stomp.mjs, public/assets/js/stomp-engine.js).
// Run with SHADOW_TEST_CHROMIUM=/path/to/chromium npm test.
// Starts Shadow itself (obfuscation on, so STomp is at seeded paths with seeded names), opens the
// real shell, and has it open a tab on a host listed in SHADOW_STOMP_HOSTS (here the fixture
// server, standing in for roblox.com). The fixture page does what HUMAN's challenge does on
// Roblox's login: writes its UI into about:blank iframes with document.open()/write(). Its report
// must match the same page loaded natively, and the shell must show the real URL and title.
// Nothing outside 127.0.0.1 is contacted.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const root = fileURLToPath(new URL("..", import.meta.url));
const scriptJSON = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");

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
  // Shadow's hooks (onStompRealm) leave nothing the page can see: no globals, no own history
  // methods, no replaced media or audio functions.
  t('traces',()=>[Object.getOwnPropertyNames(window).filter(k=>/^_[0-9a-f]{16}$/.test(k)).length,Object.getOwnPropertyNames(history).join(),
    [HTMLMediaElement.prototype.play,AudioNode.prototype.connect,history.back,history.pushState,window.fetch].map(f=>/^function [\\w ]*\\(\\) \\{ \\[native code\\] \\}$/.test(Function.prototype.toString.call(f))).join()].join('|'));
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


async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

for (const dial of [true, false]) {
  test(`STomp engine shows a listed host through Shadow's shell (${dial ? "dialing" : "classic frames"})`, { skip: !process.env.SHADOW_TEST_CHROMIUM, timeout: 90000 }, async (t) => {
    // The fixture site ("roblox.com")
    const fixture = createServer((request, response) => {
      const resource = documents()[request.url.split("?")[0]];
      if (!resource) return response.writeHead(404).end();
      response.setHeader("content-type", "text/html");
      response.end(resource.body.replace("<body>", "<title>Fixture Login</title><body><p id=hold>Press and Hold</p>"));
    });
    await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
    t.after(() => fixture.close());
    const site = `http://127.0.0.1:${fixture.address().port}`;

    // Shadow
    const port = await freePort();
    const shadow = spawn(process.execPath, ["index.js", String(port)], {
      cwd: root,
      env: { ...process.env, SHADOW_UI_SEED: "stomp-test-seed", SHADOW_OBFUSCATE: "on", WISP_ALLOW_PRIVATE: "1", SHADOW_STOMP_HOSTS: "127.0.0.1", SHADOW_STOMP_DIAL: dial ? "1" : "0", SHADOW_WORKERS: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    shadow.stdout.on("data", (d) => (log = (log + d).slice(-6000)));
    shadow.stderr.on("data", (d) => (log = (log + d).slice(-6000)));
    t.after(() => shadow.kill());
    const origin = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(origin + "/v1/api/config")).ok) break;
      } catch {}
      if (i > 150) throw new Error("Shadow didn't start:\n" + log);
      await new Promise((r) => setTimeout(r, 200));
    }
    const config = await (await fetch(origin + "/v1/api/config")).json();
    assert.match(config.stomp.dir, /^\/[a-z0-9]{6}\/$/, "seeded directory");
    assert.doesNotMatch(JSON.stringify(config.stomp), /stomp|serviceWorker\.js|core\.wasm|epoxy/i, "no package or file names in the layout");

    const profile = mkdtempSync(join(tmpdir(), "shadow-stomp-test-"));
    const chrome = connectChrome(process.env.SHADOW_TEST_CHROMIUM, profile);
    t.after(async () => {
      if (chrome.child.exitCode === null) {
        const exited = new Promise((resolve) => chrome.child.once("exit", resolve));
        chrome.child.kill("SIGKILL");
        await exited;
      }
      // Chrome's helpers can outlive it for a moment: let go of its pipes, and of the profile if it's still busy.
      for (const stream of chrome.child.stdio) stream?.destroy?.();
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {}
    });

    const { browserContextId } = await chrome.send("Target.createBrowserContext");
    const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
    await chrome.send("Runtime.enable", {}, sessionId);
    const requested = [];
    await chrome.send("Network.enable", {}, sessionId);
    const errors = [];
    let resolveResult, rejectResult;
    const result = new Promise((res, rej) => ((resolveResult = res), (rejectResult = rej)));
    chrome.listeners.add((message) => {
      if (message.method === "Network.requestWillBeSent" && message.params.request.url.startsWith(origin)) requested.push(new URL(message.params.request.url).pathname);
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method !== "Runtime.consoleAPICalled") return;
      const text = message.params.args[0]?.value;
      if (typeof text !== "string") return;
      if (text.startsWith("DOCWRITE_RESULT ")) resolveResult(JSON.parse(text.slice(16)));
      else if (text.startsWith("DOCWRITE_ERROR ")) rejectResult(new Error(text));
      else if (/STomp|PROXY/.test(text)) errors.push(text + " " + JSON.stringify(message.params.args.slice(1).map((a) => a.description ?? a.value)));
    });
    const evaluate = async (expression) => {
      const r = await chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };

    // Native baseline first, then the shell.
    await chrome.send("Page.navigate", { url: site + "/start" }, sessionId);
    const native = await result;
    assert.equal(native.open0.traces, "0||true,true,true,true,true", "the traces probe reads a clean page as clean");
    const proxiedResult = new Promise((res, rej) => ((resolveResult = res), (rejectResult = rej)));
    await chrome.send("Page.navigate", { url: origin + "/" }, sessionId);
    for (let i = 0; !(await evaluate("typeof window.tabs === 'object' && Array.isArray(window.tabs.tabsArr) && window.tabs.tabsArr.length > 0")); i++) {
      if (i > 100) throw new Error("the shell never set up its tabs");
      await new Promise((r) => setTimeout(r, 200));
    }
    // A Chrome extension with a content script, installed in Sapphire: it must run on the STomp tab.
    const zip = new JSZip();
    zip.file("manifest.json", JSON.stringify({ manifest_version: 3, name: "stomp-cs-test", version: "1.0", content_scripts: [{ matches: ["<all_urls>"], js: ["cs.js"], run_at: "document_end" }] }));
    zip.file("cs.js", "document.documentElement.setAttribute('data-cs', location.href)");
    const extension = (await zip.generateAsync({ type: "nodebuffer" })).toString("base64");
    await evaluate("tabs.ensureProxy()");
    await evaluate(`tabs.sapphire.installExtension(Uint8Array.from(atob(${JSON.stringify(extension)}), (c) => c.charCodeAt(0)).buffer, "cs.zip")`);
    // Count Shadow's realm hooks (tabs.onStompRealm is looked up per call).
    await evaluate(`window.__realms = []; { const own = tabs.onStompRealm.bind(tabs); tabs.onStompRealm = (phase, ctx) => { __realms.push([phase, !!ctx.isTop, String(ctx.url)]); return own(phase, ctx); }; }`);
    await evaluate(`tabs.createTab(${JSON.stringify(site + "/start")})`);
    const timer = setTimeout(() => rejectResult(new Error("no report from the STomp tab; errors: " + JSON.stringify(errors) + "\n" + log)), 45000);
    const proxied = await proxiedResult.finally(() => clearTimeout(timer));
    // Dialing (STomp's demo default, where the challenge was seen working) gives a written child
    // an empty document.referrer where Chromium gives the parent's URL: STomp's own behaviour,
    // left as it is. Everything else must match, and classic frames match in full.
    const withoutReferrer = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v && typeof v === "object" ? { ...v, referrer: undefined } : v]));
    if (dial) assert.deepEqual(withoutReferrer(proxied), withoutReferrer(native), "the challenge-style page under STomp matches Chromium");
    else assert.deepEqual(proxied, native, "the challenge-style page under STomp matches Chromium");

    // The shell: STomp engine, the real URL in the address bar and the page's title on the tab.
    let shown;
    for (let i = 0; i < 50; i++) {
      shown = await evaluate(`(() => { const t = tabs.tabsArr.at(-1); return { engine: t.engine ?? null, url: tabs.currentUrl(t), title: tabs.titleFor(t), scramjet: !!t.frame }; })()`);
      if (shown.title === "Fixture Login") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.deepEqual(shown, { engine: "stomp", url: site + "/login?ReturnUrl=%2Fhome", title: "Fixture Login", scramjet: false });

    // Text masking (on by default) leaves STomp's pages alone: their text and DOM stay the page's.
    const masked = await evaluate(`(() => { const d = tabs.tabsArr.at(-1).iframe.contentDocument; return { on: tabs.maskText, text: d.getElementById("hold")?.textContent, extra: d.querySelectorAll("funmathlesson,lessonnotes").length }; })()`);
    assert.deepEqual(masked, { on: true, text: "Press and Hold", extra: 0 });

    // The hooks ran in the page and in every child it wrote, pre and post.
    const realms = await evaluate("__realms");
    const count = (phase, top) => realms.filter(([p, t]) => p === phase && t === top).length;
    assert.ok(count("pre", true) >= 1 && count("post", true) >= 1, JSON.stringify(realms));
    assert.ok(count("pre", false) >= 10 && count("post", false) >= 10, "5 written children and their nested frames: " + JSON.stringify(realms));
    assert.equal(count("pre", false), count("post", false));
    // The shell's listeners are on the page: a mousedown in it counts as the user acting.
    const acted = await evaluate(`(() => { const t = tabs.tabsArr.at(-1); t.userActed = false; const d = t.iframe.contentDocument; d.body.dispatchEvent(new d.defaultView.MouseEvent("mousedown", { bubbles: true })); return t.userActed; })()`);
    assert.equal(acted, true, "mousedown reached the shell");
    // Sapphire saw the frames (content scripts, webNavigation): the page and its written children.
    const frames = await evaluate(`tabs.sapphire.registry.tab(tabs.tabsArr.at(-1).id).frames.size`);
    assert.ok(frames >= 6, `Sapphire frames: ${frames}`);
    // The content script ran in the page, and saw the page's real URL.
    let ran;
    for (let i = 0; i < 25 && !ran; i++) {
      ran = await evaluate(`tabs.tabsArr.at(-1).iframe.contentDocument.documentElement.getAttribute("data-cs")`);
      if (!ran) await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(ran, site + "/login?ReturnUrl=%2Fhome", "content script on the STomp tab");

    // Every STomp file came from the seeded directory under a seeded name.
    const stompPaths = requested.filter((p) => p.startsWith(config.stomp.dir));
    assert.ok(stompPaths.length > 3, "STomp files were loaded");
    for (const p of stompPaths) assert.doesNotMatch(p, /stomp|serviceWorker|core\.wasm|inject|epoxy|transportWorker|k3v9/i, p);

    // One service worker for the origin: Shadow's at /, with STomp's inside it.
    const registrations = await evaluate(`navigator.serviceWorker.getRegistrations().then((all) => all.map((r) => new URL(r.scope).pathname))`);
    assert.deepEqual(registrations, ["/"], "only Shadow's worker is registered");

    // Chrome stops an idle worker; STomp's part starts again knowing no controller and asks the
    // shell to shake hands again (a revive). The tab must still load after that.
    await chrome.send("ServiceWorker.enable", {}, sessionId);
    await chrome.send("ServiceWorker.stopAllWorkers", {}, sessionId);
    await new Promise((r) => setTimeout(r, 300));
    const reloaded = new Promise((res, rej) => ((resolveResult = res), (rejectResult = rej)));
    const reloadTimer = setTimeout(() => rejectResult(new Error("no report after the worker was stopped; errors: " + JSON.stringify(errors))), 30000);
    await evaluate(`tabs.load(${JSON.stringify(site + "/start")}, tabs.tabsArr.length - 1)`);
    const afterStop = await reloaded.finally(() => clearTimeout(reloadTimer));
    assert.equal(afterStop.open0.href, native.open0.href, "loads through STomp after the worker restarted");
    assert.equal((await evaluate(`tabs.tabsArr.at(-1).engine`)), "stomp");

    // Leaving Roblox puts the tab back on Scramjet.
    await evaluate(`tabs.load("shadow://new", tabs.tabsArr.length - 1)`);
    const back = await evaluate(`(() => { const t = tabs.tabsArr.at(-1); return { engine: t.engine ?? null, url: tabs.currentUrl(t) }; })()`);
    assert.deepEqual(back, { engine: null, url: "shadow://new" });
    await chrome.send("Target.disposeBrowserContext", { browserContextId });
  });
}
