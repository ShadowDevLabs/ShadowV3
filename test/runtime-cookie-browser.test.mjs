// Real-browser regression test. Run with SHADOW_TEST_CHROMIUM=/path/to/chromium npm test.
// The transport serves only synthetic documents; no Roblox accounts or services are used.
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

function documents(origin, otherOrigin) {
  const child = `<script>
    const result = { childSeesParent: document.cookie.includes('parentMarker=one'), httpOnlyHidden: !document.cookie.includes('serverSecret=') };
    document.cookie = 'childMarker=two; Path=/';
    parent.reportChild(result);
    parent.postMessage({cookieTest:'child'}, '*');
  </script>`;
  const other = `<script>parent.postMessage({cookieTest:'other', isolated:!document.cookie.includes('parentMarker=one'), ancestors:JSON.stringify(Array.from(location.ancestorOrigins))===JSON.stringify([${scriptJSON(origin)}])}, '*');</script>`;
  const opaqueNested = `<script>parent.postMessage({opaqueNestedOrigins:Array.from(location.ancestorOrigins)},'*');</script>`;
  const opaque = `<!doctype html><body><script>
    const result={cookieTest:'opaque'};
    try { void document.cookie; result.read='allowed'; } catch(e) { result.read=e.name; }
    try { document.cookie='opaqueMarker=bad; Path=/'; result.write='allowed'; } catch(e) { result.write=e.name; }
    window.addEventListener('message',event=>{
      if(!event.data?.opaqueNestedOrigins)return;
      result.ancestors=JSON.stringify(event.data.opaqueNestedOrigins)===JSON.stringify(['null',${scriptJSON(origin)}]);
      parent.postMessage(result,'*');
    });
    const child=document.createElement('iframe');child.sandbox='allow-scripts';child.srcdoc=${scriptJSON(opaqueNested)};document.body.appendChild(child);
  </script>`;
  const parent = `<!doctype html><body><script>
    (async () => {
      const result = {};
      const origin=location.origin;
      const checkAncestors=(realm,expected)=>{
        const list=realm.location.ancestorOrigins,proto=realm.DOMStringList.prototype;
        return list===realm.location.ancestorOrigins && list instanceof realm.DOMStringList &&
          Object.prototype.toString.call(list)==='[object DOMStringList]' &&
          JSON.stringify(Array.from(list))===JSON.stringify(expected) &&
          JSON.stringify(Object.keys(list))===JSON.stringify(expected.map((_,i)=>String(i))) &&
          Object.getOwnPropertyDescriptor(proto,'length').get.call(list)===expected.length &&
          proto.item.call(list,0)===(expected[0]??null) && proto.contains.call(list,origin)===expected.includes(origin) &&
          list.item(-1)===null && list.item(4294967296)===(expected[0]??null);
      };
      const written=document.createElement('iframe');
      document.body.appendChild(written);
      const childDoc=written.contentDocument;
      childDoc.open();
      childDoc.write('<p id="written-child">child</p>');
      childDoc.close();
      const openedUrl=location.href;
      result.openedChildUrls=written.contentWindow.location.href===openedUrl &&
        childDoc.URL===openedUrl && childDoc.documentURI===openedUrl && childDoc.baseURI===openedUrl &&
        !!childDoc.getElementById('written-child');
      history.replaceState(null,'','/parent-moved?after=open');
      const borrowedUrl=Object.getOwnPropertyDescriptor(Document.prototype,'URL').get;
      const borrowedUri=Object.getOwnPropertyDescriptor(Document.prototype,'documentURI').get;
      result.borrowedChildUrls=borrowedUrl.call(childDoc)===openedUrl && borrowedUri.call(childDoc)===openedUrl;
      history.replaceState(null,'','/account/page');
      written.remove();
      const resourceFrame=document.createElement('iframe');
      document.body.appendChild(resourceFrame);
      const resourceDoc=resourceFrame.contentDocument;
      resourceDoc.open();
      history.replaceState(null,'','/moved/parent');
      const loaded=new Promise(resolve=>resourceFrame.addEventListener('load',resolve,{once:true}));
      Document.prototype.write.call(resourceDoc,'<scr'+'ipt src="frame-resource.js"></scr'+'ipt>');
      resourceDoc.close();
      await loaded;
      console.log('FRAME_DEBUG '+JSON.stringify({url:resourceDoc.URL,href:resourceFrame.contentWindow.location.href,base:resourceDoc.baseURI,controller:!!resourceFrame.contentWindow.navigator.serviceWorker?.controller,html:resourceDoc.documentElement.outerHTML,timing:resourceFrame.contentWindow.performance.getEntriesByType('resource').map(r=>r.name)}));
      result.writtenScriptLoaded=resourceDoc.documentElement.getAttribute('data-frame-resource')==='loaded';
      history.replaceState(null,'','/account/page');
      resourceFrame.remove();
      result.topAncestors=checkAncestors(window,[]);
      document.cookie='parentMarker=one; Path=/';
      document.cookie='originalPath=one';
      history.replaceState(null,'','/different/page');
      const base=document.createElement('base');base.href=${scriptJSON(origin + "/assets/")};document.head.appendChild(base);
      const blank=document.createElement('iframe');document.body.appendChild(blank);
      result.blankAncestors=checkAncestors(blank.contentWindow,[origin]);
      let coercions=0;
      blank.contentWindow.location.ancestorOrigins.item({valueOf(){coercions++;return 0}});
      blank.contentWindow.location.ancestorOrigins.contains({toString(){coercions++;return origin}});
      result.ancestorArgumentCoercion=coercions===2;
      const childList=blank.contentWindow.location.ancestorOrigins;
      const throwsTypeError=fn=>{try{fn();return false}catch(error){return error.name==='TypeError'}};
      result.ancestorValidation=throwsTypeError(()=>childList.item()) &&
        throwsTypeError(()=>childList.item(Symbol())) && throwsTypeError(()=>childList.item(1n)) &&
        throwsTypeError(()=>childList.contains()) && throwsTypeError(()=>childList.contains(Symbol())) &&
        throwsTypeError(()=>DOMStringList.prototype.item.call({},0));
      result.ancestorReadonly=Reflect.set(childList,'0','changed') &&
        Reflect.defineProperty(childList,'0',{value:'changed'}) && !Reflect.deleteProperty(childList,'0') &&
        childList[0]===origin && Object.getOwnPropertyDescriptor(childList,'0').writable===false;
      result.borrowedAncestorMethods=DOMStringList.prototype.item.call(childList,0)===origin &&
        blank.contentWindow.DOMStringList.prototype.item.call(location.ancestorOrigins,0)===null;
      result.blankSeesParent=blank.contentDocument.cookie.includes('parentMarker=one');
      result.blankKeepsPath=blank.contentDocument.cookie.includes('originalPath=one');
      blank.contentDocument.cookie='blankPath=two';
      const nested=blank.contentDocument.createElement('iframe');blank.contentDocument.body.appendChild(nested);
      result.nestedAncestors=checkAncestors(nested.contentWindow,[origin,origin]);
      result.nestedSeesParent=nested.contentDocument.cookie.includes('parentMarker=one');
      const srcdoc=document.createElement('iframe');srcdoc.srcdoc='<p>child</p>';
      const srcdocLoaded=new Promise(resolve=>srcdoc.onload=resolve);document.body.appendChild(srcdoc);await srcdocLoaded;
      result.srcdocAncestors=checkAncestors(srcdoc.contentWindow,[origin]);
      result.srcdocKeepsPath=srcdoc.contentDocument.cookie.includes('originalPath=one');
      srcdoc.contentDocument.cookie='srcdocPath=three';
      window.reportChild=child=>{Object.assign(result,child);result.syncParentSeesChild=document.cookie.includes('childMarker=two');};
      let count=0;
      const messages=new Promise(resolve=>window.addEventListener('message',event=>{
        const data=event.data;
        if(data?.cookieTest==='child')result.messageParentSeesChild=document.cookie.includes('childMarker=two');
        else if(data?.cookieTest==='other'){result.otherOriginIsolated=data.isolated;result.crossOriginAncestors=data.ancestors;}
        else if(data?.cookieTest==='outside')result.pathIsolated=data.isolated;
        else if(data?.cookieTest==='opaque'){result.opaqueRead=data.read;result.opaqueWrite=data.write;result.opaqueNestedAncestors=data.ancestors;}
        else return;
        if(++count===4)resolve();
      }));
      for(const url of [${scriptJSON(origin + "/account/child")},${scriptJSON(otherOrigin + "/other")},${scriptJSON(origin + "/outside")}]) {
        const f=document.createElement('iframe');f.src=url;document.body.appendChild(f);
      }
      const sandbox=document.createElement('iframe');sandbox.sandbox='allow-scripts';sandbox.srcdoc=${scriptJSON(opaque)};document.body.appendChild(sandbox);
      await messages;
      const database=await new Promise((resolve,reject)=>{
        const request=indexedDB.open('domstringlist-test',1);
        request.onupgradeneeded=()=>request.result.createObjectStore('one');
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
      result.otherStringListWorks=database.objectStoreNames.length===1 &&
        DOMStringList.prototype.item.call(database.objectStoreNames,0)==='one' && database.objectStoreNames.contains('one');
      database.close();
      for(let i=0;i<50;i++)blank.contentDocument.cookie='burst='+i+'; Path=/';
      // Chromium may retain another document's cached cookie value for this
      // task. Check the writer immediately, then the parent after sync settles.
      result.syncBurst=blank.contentDocument.cookie.includes('burst=49');
      await new Promise(resolve=>setTimeout(resolve,700));
      result.parentSeesBlank=document.cookie.includes('blankPath=two');
      result.parentSeesSrcdoc=document.cookie.includes('srcdocPath=three');
      result.settledBurst=document.cookie.includes('burst=49');
      result.opaqueWriteBlocked=!document.cookie.includes('opaqueMarker=');
      console.log('COOKIE_RESULT '+JSON.stringify(result));
    })().catch(error=>console.log('COOKIE_ERROR '+error.stack));
  </script>`;
  return {
    "/account/page": { body: parent },
    "/account/frame-resource.js": { type: "application/javascript", body: "document.documentElement.setAttribute('data-frame-resource','loaded')" },
    "/account/child": { body: child, headers: [["set-cookie", "serverSecret=hidden; HttpOnly; Path=/"]] },
    "/other": { body: other },
    "/outside": { body: `<script>parent.postMessage({cookieTest:'outside',isolated:!document.cookie.includes('originalPath=')&&!document.cookie.includes('blankPath=')&&!document.cookie.includes('srcdocPath=')},'*')</script>` },
  };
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

test("cookies and ancestor origins match Chromium across frames and sandboxes", { skip: !process.env.SHADOW_TEST_CHROMIUM, timeout: 30000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), "shadow-cookie-test-"));
  const chrome = connectChrome(process.env.SHADOW_TEST_CHROMIUM, profile);
  t.after(async () => {
    if (chrome.child.exitCode === null) {
      const exited = new Promise(resolve => chrome.child.once("exit", resolve));
      chrome.child.kill();await exited;
    }
    rmSync(profile, { recursive: true, force: true });
  });
  const server = createServer((request, response) => {
    const path = request.url.split("?")[0];if(path.includes('frame-resource'))console.log('SERVERGET '+path);
    const nativeOrigin = `http://127.0.0.1:${server.address().port}`;
    try {
      if (path === "/proxy") {
        const payloads = documents("https://fixture.test", "https://other.test");
        response.setHeader("content-type", "text/html");
        return response.end(`<iframe id="guest"></iframe><script src="/scramjet/scramjet.js"></script><script src="/controller/controller.api.js"></script><script>
          (async()=>{
            await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
            if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));
            const payloads=${scriptJSON(payloads)};
            const transport={init:async()=>{},request:async url=>{console.log('FRAME_FETCH '+url.href);const r=payloads[url.pathname];if(!r)return {status:404,statusText:'Not Found',headers:[],body:null};return {status:200,statusText:'OK',headers:[['content-type',r.type||'text/html'],...(r.headers||[])],body:new Blob([r.body]).stream()}},connect:()=>{throw Error('Unexpected WebSocket')}};
            const controller=new $scramjetController.Controller({serviceworker:navigator.serviceWorker.controller,transport});await controller.wait();controller.createFrame(document.getElementById('guest')).go('https://fixture.test/account/page');
          })().catch(e=>console.log('COOKIE_ERROR '+e.stack));
        </script>`);
      }
      if (path === "/sw.js") {
        response.setHeader("content-type", "application/javascript");
        return response.end(`importScripts('/controller/controller.sw.js');self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if($scramjetController.shouldRoute(e))e.respondWith($scramjetController.route(e))});`);
      }
      if (path.startsWith("/controller/") || path.startsWith("/scramjet/")) {
        const name = path.split("/").pop();
        const body = readFileSync(join(path.startsWith("/controller/") ? controllerPath : scramjetPath, name));
        response.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : "application/javascript");
        return response.end(name.endsWith(".js") ? patchRuntime(path, body.toString()) : body);
      }
      const resource = documents(nativeOrigin, nativeOrigin.replace("127.0.0.1", "localhost"))[path];
      if (!resource) return response.writeHead(404).end();
      response.setHeader("content-type", resource.type ?? "text/html");
      for (const [name, value] of resource.headers ?? []) response.setHeader(name, value);
      response.end(resource.body);
    } catch (error) { response.writeHead(500).end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  async function run(path) {
    const { browserContextId } = await chrome.send("Target.createBrowserContext");
    const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
    await chrome.send("Runtime.enable", {}, sessionId);await chrome.send("Network.enable", {}, sessionId);await chrome.send("Log.enable",{},sessionId);
    let listener, timer;
    const result = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`No cookie result for ${path}`)), 12000);
      listener = message => {
        if(message.sessionId!==sessionId)return;
        if (message.method==='Runtime.exceptionThrown'||message.method==='Log.entryAdded'||message.method==='Network.loadingFailed')console.log('DIAG '+JSON.stringify(message.params).slice(0,900));
        if(message.method==='Network.responseReceived' && message.params.type==='Script')console.log('RESPONSE '+JSON.stringify([message.params.response.url,message.params.response.status,message.params.response.mimeType,message.params.response.fromServiceWorker,message.params.response.headers]));
        if(message.method!=='Runtime.consoleAPICalled')return;
        if(['error','warn','warning'].includes(message.params.type))console.log('DIAG '+JSON.stringify(message.params.args).slice(0,1200));
        const text = message.params.args[0]?.value;
        if (typeof text==='string' && /^FRAME_/.test(text)) console.log(text.slice(0,5500));
        if (text?.startsWith("COOKIE_RESULT ")) resolve(JSON.parse(text.slice(14)));
        else if (text?.startsWith("COOKIE_ERROR ")) reject(new Error(text));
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
  const expected = Object.fromEntries(["blankSeesParent", "blankKeepsPath", "parentSeesBlank", "nestedSeesParent", "srcdocKeepsPath", "parentSeesSrcdoc", "childSeesParent", "httpOnlyHidden", "syncParentSeesChild", "messageParentSeesChild", "otherOriginIsolated", "pathIsolated", "syncBurst", "settledBurst", "opaqueWriteBlocked"].map(key => [key, true]));
  for (const key of ["openedChildUrls", "borrowedChildUrls", "writtenScriptLoaded", "topAncestors", "blankAncestors", "nestedAncestors", "srcdocAncestors", "crossOriginAncestors", "opaqueNestedAncestors", "borrowedAncestorMethods", "ancestorArgumentCoercion", "ancestorValidation", "ancestorReadonly", "otherStringListWorks"]) expected[key]=true;
  Object.assign(expected, { opaqueRead: "SecurityError", opaqueWrite: "SecurityError" });
  assert.deepEqual(await run("/account/page"), expected, "native Chromium baseline");
  assert.deepEqual(await run("/proxy"), expected, "patched Scramjet runtime");
});
