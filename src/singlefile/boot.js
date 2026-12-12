// Single-file build: the page side, inlined into the .svg and .html (scripts/singlefile.mjs).
//
// 1. Unpacks the site (base91 → AES-GCM → gzip) into Cache Storage, once per build. In the
//    external build it downloads that pack over the relay instead, and checks for a newer one.
// 2. Picks a relay: the one that worked last time first, then the list in groups of three, first
//    to connect wins. Only a hash of the winner is kept in storage.
// 3. Registers the loader next to this file (scope: this folder) and opens the site in a frame,
//    passing on this page's ?query and #hash. The frame's title and icon are copied onto this page
//    (and posted to a cross-origin launcher frame around it).
// __SF_BOOT__ is filled in by the build; __SF_EXTERNAL__ with the download code, or nothing.
(async () => {
  const B = __SF_BOOT__;
  const d = document;
  const XHTML = "http://www.w3.org/1999/xhtml";
  const frame = d.getElementById(B.ids.f);
  const note = d.getElementById(B.ids.m);
  const say = (text) => {
    note.textContent = text;
    note.style.display = text ? "block" : "none";
  };
  const unbase = (text) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
  const unmask = (data, mask) => data.map((b, i) => b ^ mask[i % mask.length]);
  const decode91 = (text) => {
    const alphabet = B.a;
    const values = new Int16Array(128).fill(-1);
    for (let i = 0; i < 91; i++) values[alphabet.charCodeAt(i)] = i;
    const out = new Uint8Array(text.length);
    let used = 0,
      queue = 0,
      bits = 0,
      low = -1;
    for (let i = 0; i < text.length; i++) {
      const digit = values[text.charCodeAt(i)];
      if (digit < 0) continue; // line breaks
      if (low < 0) {
        low = digit;
        continue;
      }
      const value = low + digit * 91;
      low = -1;
      queue |= value << bits;
      bits += (value & 8191) > 88 ? 13 : 14;
      while (bits > 7) {
        out[used++] = queue & 255;
        queue >>>= 8;
        bits -= 8;
      }
    }
    if (low >= 0) out[used++] = (queue | (low << bits)) & 255;
    return out.subarray(0, used);
  };
  const gunzip = async (bytes) =>
    new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const decrypt = async (bytes, keyBytes) => {
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)));
  };
  const KEY = unmask(unbase(B.k[0]), unbase(B.k[1]));
  const RELAYS = JSON.parse(new TextDecoder().decode(unmask(unbase(B.w[0]), unbase(B.w[1]))));

  // ------------------------------------------------------------------ the frame's title and icon
  window.__sfHost = true;
  Object.defineProperty(window, "shadowUI", {
    configurable: true,
    get() {
      try {
        return frame.contentWindow.shadowUI;
      } catch {}
    },
  });
  const show = (title, icon) => {
    if (title && d.title !== title) d.title = title;
    if (icon) {
      let link = d.querySelector('link[rel~="icon"]');
      if (!link) {
        let head = d.getElementsByTagNameNS(XHTML, "head")[0] ?? d.head;
        if (!head) head = d.documentElement.insertBefore(d.createElementNS(XHTML, "head"), d.documentElement.firstChild);
        link = head.appendChild(d.createElementNS(XHTML, "link"));
        link.setAttribute("rel", "icon");
      }
      if (link.getAttribute("href") !== icon) {
        link.removeAttribute("type");
        link.setAttribute("href", icon);
      }
    }
    // A launcher on another site frames this page: it can't read us, so tell it. It can't load
    // this site's own icon paths either (they're served from the cache), so those go as data.
    if (parent !== window) {
      const post = (href) => parent.postMessage({ [B.t]: [title, href] }, "*");
      if (!icon || !icon.startsWith(location.origin + "/")) return post(icon);
      if (iconData[0] === icon) return post(iconData[1]);
      frame.contentWindow
        .fetch(icon)
        .then((r) => r.blob())
        .then(
          (blob) =>
            new Promise((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.readAsDataURL(blob);
            }),
        )
        .then((data) => {
          iconData = [icon, data];
          post(data);
        })
        .catch(() => post(null));
    }
  };
  let iconData = [];
  // Watches the frame's document. A page can replace its document without the frame firing "load",
  // so a slow check re-attaches to whatever document is there now.
  let watched = null;
  let watching = null;
  const attach = () => {
    let doc;
    try {
      doc = frame.contentDocument;
    } catch {
      return;
    }
    const target = doc?.head ?? doc?.documentElement;
    if (!target || target === watched) return;
    watching?.disconnect();
    watched = target;
    const mirror = () => show(doc.title, doc.querySelector('link[rel~="icon"]')?.href);
    mirror();
    watching = new MutationObserver(mirror);
    watching.observe(target, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["href"] });
  };
  frame.addEventListener("load", () => {
    attach();
    try {
      frame.focus();
    } catch {}
  });
  setInterval(attach, 1000);

  // ------------------------------------------------------------------ relays
  const hashOf = async (text) =>
    btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(B.c.slice(0, 2) + text)))));
  const opens = (url, ms) =>
    new Promise((resolve, reject) => {
      let ws;
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        reject(new Error("timeout"));
      }, ms);
      try {
        ws = new WebSocket(url);
      } catch (error) {
        clearTimeout(timer);
        return reject(error);
      }
      ws.onopen = () => {
        clearTimeout(timer);
        ws.close();
        resolve(url);
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("refused"));
      };
    });
  const firstOf = (list, ms) =>
    new Promise((resolve, reject) => {
      let left = list.length;
      if (!left) return reject(new Error("none"));
      for (const url of list) opens(url, ms).then(resolve, () => --left || reject(new Error("none")));
    });
  const pickRelay = async () => {
    const preferred = [...RELAYS.p],
      fallback = [...RELAYS.f],
      queue = [];
    while (preferred.length || fallback.length) queue.push(...preferred.splice(0, 2), ...fallback.splice(0, 1));
    if (queue.length < 2) return queue[0] ?? "";
    let remembered = "";
    try {
      remembered = localStorage.getItem(B.r) || "";
    } catch {}
    if (remembered) {
      const hashes = await Promise.all(queue.map(hashOf));
      const at = hashes.indexOf(remembered);
      if (at >= 0) {
        const [url] = queue.splice(at, 1);
        try {
          return await opens(url, 3000);
        } catch {}
      }
    }
    for (let i = 0; i < queue.length; i += 3) {
      try {
        const url = await firstOf(queue.slice(i, i + 3), 5000);
        try {
          localStorage.setItem(B.r, await hashOf(url));
        } catch {}
        return url;
      } catch {}
    }
    return queue[0];
  };

  // ------------------------------------------------------------------ files
  const install = async (cache, packed) => {
    const bytes = await gunzip(await decrypt(packed, KEY));
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const headLength = view.getUint32(0, true);
    const index = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headLength)));
    const start = 4 + headLength;
    for (let i = 0; i < index.length; i += 24) {
      await Promise.all(
        index
          .slice(i, i + 24)
          .map(([path, type, at, size]) => cache.put(B.p + path, new Response(bytes.slice(start + at, start + at + size), { headers: { "content-type": type } }))),
      );
    }
  };
  __SF_EXTERNAL__

  try {
    if (location.protocol === "file:")
      throw new Error("This file can't run from your disk. Upload it with " + B.l + " to a website (or serve the folder over http://localhost) and open it there.");
    if (!("serviceWorker" in navigator) || !self.caches || !crypto.subtle)
      throw new Error("This browser can't run it here. Open it over https in a normal (not private) window.");
    const base = new URL(".", location.href);
    const relay = pickRelay();
    const home = await caches.open(B.c);
    let version = "";
    if (B.x) version = await externalReady(home, relay);
    else if (!(await home.match(B.p + "/__ok"))) {
      say("Unpacking...");
      await install(home, decode91(d.getElementById(B.ids.p).textContent));
      await home.put(B.p + "/__ok", new Response("1"));
    }
    try {
      navigator.storage?.persist?.();
    } catch {}
    say("Connecting...");
    const hosts = [...RELAYS.p, ...RELAYS.f].map((u) => new URL(u).host);
    await home.put(B.p + "/__wisp", new Response(JSON.stringify({ w: await relay, l: hosts, a: B.x ? EXTERNAL.a : "" })));
    if (B.x) later(home, relay);

    say("Starting...");
    // The external build restarts the loader on a new pack with a new address (?v=), so it reads it.
    const loaderUrl = new URL(B.l + (version ? "?v=" + version : ""), base);
    let reg;
    for (let attempt = 0; !reg; attempt++) {
      try {
        reg = await navigator.serviceWorker.register(loaderUrl, { scope: base.pathname });
      } catch (error) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        let why = "";
        try {
          const probe = await fetch(loaderUrl, { cache: "no-store" });
          why = " " + B.l + " answered " + probe.status + " (" + (probe.headers.get("content-type") || "no content type") + ").";
        } catch (probeError) {
          why = " " + B.l + " could not be fetched: " + probeError.message + ".";
        }
        throw new Error("Could not start: " + error.message + "." + why + " It has to sit in the same folder as this file.");
      }
    }
    const worker = reg.installing || reg.waiting || reg.active;
    if (worker.state !== "activated")
      await new Promise((resolve) => worker.addEventListener("statechange", () => worker.state === "activated" && resolve()));
    reg.active?.postMessage({ sf: "reset" });
    for (const name of await caches.keys()) if (/^sf[0-9a-f]{10}$/.test(name) && name !== B.c && name !== version) await caches.delete(name);
    frame.src = base.pathname + location.search + location.hash;
    say("");
  } catch (error) {
    say(String(error?.message || error));
  }
})();
