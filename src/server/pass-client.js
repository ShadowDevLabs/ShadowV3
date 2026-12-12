// Inlined into decoy.html's loader by obfuscation.mjs (at the /*__PASS__*/ marker). Defines passReady():
// a promise that resolves once this browser holds a page pass (src/server/page-pass.mjs), solving the
// proof of work in Web Workers and running the invisible CAPTCHA, if configured, at the same time.
// ES5 on purpose: the decoy must load on old school Chromebooks.
var passReady = (function () {
  var API = "/v1/api/session";

  // SHA-256 over ASCII "prefix + decimal nonce". Returns the first nonce (as a string) whose digest has
  // at least `bits` leading zero bits, or null after `limit` tries. Runs in a worker or, as a fallback,
  // on the main thread in slices. No allocation inside the loop.
  function core() {
    // Int32Array wraps the unsigned constants to the signed 32-bit values the arithmetic below uses.
    var K = new Int32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
    var IV = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var W = new Int32Array(64), H = new Int32Array(8), buf = new Uint8Array(256);
    function compress(off) {
      var t, x, y;
      for (t = 0; t < 16; t++) { x = off + t * 4; W[t] = (buf[x] << 24) | (buf[x + 1] << 16) | (buf[x + 2] << 8) | buf[x + 3]; }
      for (t = 16; t < 64; t++) {
        x = W[t - 15]; y = W[t - 2];
        W[t] = (W[t - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[t - 7] +
          (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7], t1, t2;
      for (t = 0; t < 64; t++) {
        t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
        t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return function solve(prefix, bits, start, step, limit) {
      var L = prefix.length, i, n, s, len, blocks, z;
      for (i = 0; i < L; i++) buf[i] = prefix.charCodeAt(i);
      for (n = start; limit-- > 0; n += step) {
        s = String(n); len = L + s.length;
        for (i = 0; i < s.length; i++) buf[L + i] = s.charCodeAt(i);
        blocks = (len + 72) >> 6;
        for (i = len; i < blocks * 64; i++) buf[i] = 0;
        buf[len] = 0x80;
        buf[blocks * 64 - 1] = (len << 3) & 255; buf[blocks * 64 - 2] = (len >>> 5) & 255;
        for (i = 0; i < 8; i++) H[i] = IV[i];
        for (i = 0; i < blocks; i++) compress(i * 64);
        z = Math.clz32(H[0]);
        if (z === 32) z += Math.clz32(H[1]);
        if (z >= bits) return s;
      }
      return null;
    };
  }

  function pow(c, bits) {
    var prefix = c + ":";
    return new Promise(function (resolve) {
      var workers = [], done = false;
      var finish = function (n) { if (done || n == null) return; done = true; workers.forEach(function (w) { w.terminate(); }); resolve(n); };
      try {
        var url = URL.createObjectURL(new Blob(["var s=(" + core + ")();onmessage=function(e){var d=e.data;postMessage(s(d[0],d[1],d[2],d[3],1e15))}"], { type: "text/javascript" }));
        var count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
        for (var i = 0; i < count; i++) {
          var w = new Worker(url);
          w.onmessage = function (e) { finish(e.data); };
          w.postMessage([prefix, bits, i, count]);
          workers.push(w);
        }
        URL.revokeObjectURL(url);
      } catch (e) {
        // Workers blocked (CSP, policy): solve here in ~20 ms slices so the decoy stays responsive.
        var solve = core(), n = 0;
        (function slice() {
          var hit = solve(prefix, bits, n, 1, 20000);
          n += 20000;
          if (hit != null) finish(hit); else setTimeout(slice, 0);
        })();
      }
    });
  }

  // Resolves with a token, or null if the provider's script can't load (some filters block it) or no
  // token comes within 10 s.
  function captcha(cfg) {
    return new Promise(function (resolve) {
      if (!cfg) return resolve(null);
      var settled = false, done = function (t) { if (!settled) { settled = true; resolve(t || null); } };
      setTimeout(done, 10000);
      var ts = cfg.provider === "turnstile", cb = "__c" + Math.random().toString(36).slice(2);
      var box = document.createElement("div");
      box.style.cssText = "position:fixed;bottom:12px;right:12px;z-index:2147483647";
      window[cb] = function () {
        try {
          if (ts) {
            window.turnstile.render(box, { sitekey: cfg.sitekey, action: "page", appearance: "interaction-only", callback: done, "error-callback": function () { done(); } });
          } else {
            var id = window.hcaptcha.render(box, { sitekey: cfg.sitekey, size: "invisible", callback: done, "error-callback": function () { done(); }, "close-callback": function () { done(); } });
            window.hcaptcha.execute(id);
          }
        } catch (e) { done(); }
      };
      var s = document.createElement("script");
      s.async = true;
      s.src = ts ? "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=" + cb
        : "https://js.hcaptcha.com/1/api.js?render=explicit&onload=" + cb;
      s.onerror = function () { done(); };
      (document.body || document.documentElement).appendChild(box);
      document.head.appendChild(s);
    });
  }

  var json = function (r) { if (!r.ok) throw r.status; return r.json(); };
  var get = function (q) { return fetch(API + (q || ""), { credentials: "same-origin", cache: "no-store" }).then(json); };
  var mint = function (ch, token) {
    return pow(ch.c, ch.bits).then(function (n) {
      return fetch(API, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ c: ch.c, n: n, t: token }) }).then(json);
    });
  };

  var ready;
  return function passReady() {
    return ready || (ready = get().then(function (ch) {
      if (ch.ok || !ch.c) return; // already holds a pass, or the gate is off
      var token = captcha(ch.captcha);
      if (!ch.captcha) return mint(ch, null);
      // Work while the CAPTCHA runs; a challenge lives two minutes, so start the PoW on a fresh one if
      // the CAPTCHA can't be had and the server allows a harder no-CAPTCHA proof.
      return Promise.all([token, pow(ch.c, ch.bits)]).then(function (r) {
        if (r[0]) {
          return fetch(API, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ c: ch.c, n: r[1], t: r[0] }) }).then(json);
        }
        if (!ch.fallback) throw "captcha";
        return get("?nocap=1").then(function (c2) { return c2.ok ? c2 : mint(c2, null); });
      });
    })["catch"](function (e) { ready = null; throw e; }));
  };
})();
