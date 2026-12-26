import { installAncestorOrigins } from "./runtime-ancestor-origins.mjs";

// Speed and fidelity fixes to the proxy runtime, applied as its files are served (obfuscation.mjs, or
// index.js with obfuscation off). Each target must match exactly once, so if a package update changes
// it, startup fails here instead of shipping an unpatched runtime. Re-check or drop the patch then.
//
// Written against Scramjet 3.0.0-alpha.1 from the GitHub "latest" release (see vendor/scramjet/).
// Dropped in the move from 2.0.67-alpha.2, because upstream fixed them:
//   - Storage key(n) returned the n-th value instead of its name.
//   - The base URL getter walked the whole document for <base> on every URL (v3 tracks <base> while rewriting).
// Every proxied document (pages, iframes, ad frames) decodes the base64 rewriter wasm (~800 KB) with
// Uint8Array.from(atob(s), (c) => c.charCodeAt(0)): a function call per byte, ~30x slower than a
// plain loop. Same result, in the page's inject script and in the code it writes into workers.
const fastBase64 = (b64) =>
  `((s)=>{const b=new Uint8Array(s.length);for(let k=0;k<s.length;k++)b[k]=s.charCodeAt(k);return b})(atob(${b64}))`;

export const PATCHES = {
  "/controller/controller.inject.js": [
    ["let t=Uint8Array.from(atob(self.WASM),e=>e.charCodeAt(0));", `let t=${fastBase64("self.WASM")};`],
    // Looking for the controller frame, the inject script walks up through parent windows and reads
    // each one's client. A cross-origin ancestor (Shadow framed or cloaked by another site) threw a
    // SecurityError there, so the frame got no client at all and its rewritten scripts failed with
    // "<name> is not defined" (HUMAN's captcha frame on Roblox's login). Stop at that ancestor instead.
    [
      "for(;e.parent!==e;){let r=e[i.pX];if(!r){e=e.parent.window;continue}",
      "for(;e.parent!==e;){let r;try{r=e[i.pX]}catch{break}if(!r){e=e.parent.window;continue}",
    ],
    // All documents attached to this controller use its live jar. Independent
    // snapshots leave a parent reading stale cookies when a child synchronously
    // calls it or posts a completion message after setting document.cookie.
    [
      "let s={config:this.init.sjconfig,prefix:this.init.prefix,cookieJar:this.cookieJar",
      "o&&(this.cookieJar=o.controller.cookieJar);let s={config:this.init.sjconfig,prefix:this.init.prefix,cookieJar:this.cookieJar",
    ],
  ],
  "/controller/controller.api.js": [
    ["setWasm(Uint8Array.from(atob(self.WASM), (c) => c.charCodeAt(0)));", `setWasm(${fastBase64("self.WASM")});`],
  ],
  "/scramjet/scramjet.js": [
    // A Document getter borrowed from another window still reads its receiver.
    // Decode the native URL passed to the getter, including its own query and fragment.
    [
      'let H=t=>(0,s.Yl)(t,e.context.prefix.href)?e.url.href:',
      'let H=t=>(0,s.Yl)(t,e.context.prefix.href)?e.unrewriteUrl(t):',
    ],
    // A parent can call its Document.prototype.write on a child document. Use the
    // target document's rewrite context and keep its incremental writer across calls.
    [
      'function W(t){let r=e.box.writeRewriters.get(t);return r||(r=new n.Kq(e.context,e.meta,{loadScripts:!1,inline:!0,source:e.url.href,apisource:"Document.prototype.write"}),e.box.writeRewriters.set(t,r)),r}',
      'function W(t){let r=e.box.writeRewriters.get(t);if(r)return r;const owner=e.box.documents.get(t)??e;r=new n.Kq(owner.context,owner.meta,{loadScripts:!1,inline:!0,source:owner.url.href,apisource:"Document.prototype.write"});e.box.writeRewriters.set(t,r);return r}',
    ],
    // Location's URL fields are emulated upstream, but ancestorOrigins is still
    // a TODO. Expose the virtual frame ancestry without the embedder's origin.
    [
      "return o.toString=new Proxy(t.location.toString,",
      `return (${installAncestorOrigins})(e,t,o),o.toString=new Proxy(t.location.toString,`,
    ],
    // A document's cookie URL is fixed when it is created. about:blank and
    // srcdoc inherit their creator's cookie URL, including its original path;
    // neither <base> nor a later history.replaceState changes that URL.
    [
      "this.creator=r,this.sandboxedOrigin=this.captureSandboxedOrigin()",
      "this.creator=r,this.cookieUrl=C(this.url)&&r?r.cookieUrl:this.url,this.sandboxedOrigin=this.captureSandboxedOrigin()",
    ],
    [
      "get cookie(){return super.cookie,e.context.cookieJar.getCookies(e.url,!0)}set cookie(t){super.cookie,e.context.cookieJar.setCookies(t,e.url),e.init.sendSetCookie([{url:e.url,cookie:t}])}",
      'get cookie(){super.cookie;if(e.originKey!==e.cookieUrl.origin)throw e.errors.domException("SecurityError",{read:"cookie",on:"Document",detail:"The document has an opaque origin."});return e.context.cookieJar.getCookies(e.cookieUrl,!0)}set cookie(t){super.cookie;if(e.originKey!==e.cookieUrl.origin)throw e.errors.domException("SecurityError",{set:"cookie",on:"Document",detail:"The document has an opaque origin."});e.context.cookieJar.setCookies(t,e.cookieUrl),e.init.sendSetCookie([{url:e.cookieUrl,cookie:t}])}',
    ],
    // srcdoc keeps its container's base URL. An about:srcdoc parent has the
    // serialized origin "null", which cannot be passed to new URL(). Keeping
    // the URL objects' hrefs also preserves paths used by relative resources.
    [
      "origin:new a.xP(r.origin.origin),base:new a.xP(r.origin.origin)",
      "origin:new a.xP(r.origin.href),base:new a.xP(r.base.href)",
    ],
    // getRewriter() still compiles the 600 KB rewriter wasm on every call, on the page's thread:
    // `new WebAssembly.Module()` runs before initSync() returns early. Compile once and keep it on
    // `u`, the rewriter pool array.
    ["(0,i.QR)({module:new o.cu(n)})", "(0,i.QR)({module:u.wasm??=new o.cu(n)})"],
    // The Storage proxy only passes through names Storage.prototype had when Scramjet started, so
    // methods sites add later (Momentum's getObject) read as missing items (undefined). Prototype wins now.
    ["C={get(e,t){if(S(t))return(0,i.rF)(e,t);", "C={get(e,t){if(S(t)||t in Object.getPrototypeOf(e))return(0,i.rF)(e,t);"],
    // The browser adds Accept-Language after a service worker, so requests went out without one and
    // sites picked a language from the server's IP (Google in Chinese). Send Chrome's form of the
    // browser's languages: "en-US,en;q=0.9".
    [
      "toRawHeaders(){let e=",
      'toRawHeaders(){"accept-language"in this.headers||(this.headers["accept-language"]=(navigator.languages?.length?navigator.languages:["en-US"]).map((l,i)=>i?`${l};q=${Math.max(.1,1-i/10).toFixed(1)}`:l).join(","));let e=',
    ],
  ],
};

// Scramjet's client snapshots every built-in's descriptors before hooking anything, in each proxied
// document. It copied the whole prototype chain per constructor (EventTarget/Node/Element/
// HTMLElement again for each of ~150 element classes): about 30 ms of a ~80 ms page setup. Each
// prototype is now snapshotted once (still before any hook runs) and a class's merged view is
// built from those snapshots the first time it's asked for. Same result, same timing guarantees.
PATCHES["/scramjet/scramjet.js"].push([
  'saveNatives(){for(let e of(0,p.Ze)((0,p.SP)(this.global))){let t=this.global[e];if("function"==typeof t&&"prototype"in t){let r=(0,p.dR)(null),n=e=>{let t=(0,p.Cw)(e);t&&n(t),(0,p.EE)(r,(0,p.y2)(e))};n(t.prototype),this.nativeStore.set(e,r)}}let e=(0,p.dR)(null),t=r=>{let n=(0,p.Cw)(r);n&&t(n),(0,p.EE)(e,(0,p.y2)(r))};t(this.global),this.nativeStore.set("window",e)}',
  'saveNatives(){const P=new Map,own=o=>{let d=P.get(o);return d||(d=(0,p.y2)(o),P.set(o,d)),d},chain=o=>{let c=[];for(let x=o;x;x=(0,p.Cw)(x))c.push(own(x));return c},L=new Map;for(let e of(0,p.Ze)((0,p.SP)(this.global))){let t=this.global[e];if("function"==typeof t&&"prototype"in t)L.set(e,chain(t.prototype))}L.set("window",chain(this.global));const S=this.nativeStore,g=S.get.bind(S),h=S.has?S.has.bind(S):()=>!1;S.get=k=>{let r=g(k);if(r||!L.has(k))return r;let c=L.get(k),o=(0,p.dR)(null);for(let i=c.length-1;i>=0;i--)(0,p.EE)(o,c[i]);for(const n of Object.keys(o))o[n]={...o[n]};S.set(k,o);return o};S.has=k=>h(k)||L.has(k)}',
]);
// Experiment (on by default on slop-test; SHADOW_PX_NOWRAP=0 turns it off): don't wrap computed property reads (obj[key]) in scripts that run
// in HUMAN's frames (base on a px-cloud / px-cdn / perimeterx host). Their captcha's bytecode VM
// does every property read that way and crashes under the wrapper ("reading 'pti'"). Costs: those
// scripts see the real location/parent/top through computed reads.
if (process.env.SHADOW_PX_NOWRAP !== "0")
  PATCHES["/scramjet/scramjet.js"].push([
    "for(let e of(0,s.BR)(r.config.flags))p[e]=(0,n.U5)(e,r);",
    "for(let e of(0,s.BR)(r.config.flags))p[e]=(0,n.U5)(e,r);try{/(^|\\.)(px-cloud|px-cdn|perimeterx|pxchk)\\.net$/i.test(new URL(a.base.href).hostname)&&(p.disableComputedWrap=!0)}catch{}",
  ]);

// Intercept(Class) gives the class's prototype (and the class itself) a fresh prototype holding
// every native member of the interface it wraps, so `super.x` in its methods reaches the native x.
// That copied hundreds of descriptors per interface (all of window's for Window) into new objects,
// ~40 ms of every proxied document's start. Only the members the class reaches through `super.`
// are copied now; a class that uses `super[...]` still gets everything.
PATCHES["/scramjet/scramjet.js"].push([
  "let l=(0,p.y2)(e.prototype),c=(0,p.y2)(e),u={};(0,p.$T)(u,this.nativeStore.get(o)),(0,p.Cu)(e.prototype,u);let h={},d=(0,p.y2)(a),f=this.slots.get(a);",
  "let l=(0,p.y2)(e.prototype),c=(0,p.y2)(e),u={},U=(()=>{let s=Function.prototype.toString.call(e);if(s.includes(\"super[\"))return null;let n=new Set;for(let m of s.matchAll(/super\\.([\\w$]+)/g))n.add(m[1]);return n})(),K=D=>{if(!U)return D;let F={};for(let k of U)k in D&&(F[k]=D[k]);return F};(0,p.$T)(u,K(this.nativeStore.get(o))),(0,p.Cu)(e.prototype,u);let h={},d=U?(()=>{let F={};for(let k of U){let q=(0,p.R7)(a,k);q&&(F[k]=q)}return F})():(0,p.y2)(a),f=this.slots.get(a);",
]);

// A page that fails to load (site down, dropped connection, the tab's proxy gone) got the browser's own
// error page ("might be temporarily down or moved permanently"), or a line of plain text. Page loads get
// Shadow's error page instead (proxyErrorPage in sw.js); everything else still gets a network error.
PATCHES["/controller/controller.sw.js"] = [
  [
    'if(!r)return new Response("Proxy controller for this page is gone; reload the proxy page.",{status:503,headers:{"content-type":"text/plain"}});',
    'if(!r)return self.proxyErrorPage?.(e.request,Error("The proxy for this tab stopped. Reload the page."))??new Response("Proxy controller for this page is gone; reload the proxy page.",{status:503,headers:{"content-type":"text/plain"}});',
  ],
  [
    'catch(e){return console.error("Service Worker error:",e),Response.error()}',
    'catch(t){return console.error("Service Worker error:",t),self.proxyErrorPage?.(e.request,t)??Response.error()}',
  ],
];

/** `text` (a runtime file served at `url`) with its patches applied. */
export function patchRuntime(url, text) {
  for (const [from, to] of PATCHES[url] ?? []) {
    if (text.split(from).length !== 2) throw new Error(`[runtime-patches] ${url}: expected this once, check it after a package update: ${from}`);
    text = text.replace(from, () => to);
  }
  return text;
}
