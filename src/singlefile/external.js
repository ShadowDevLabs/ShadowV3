// Single-file external build: pasted into boot.js at __SF_EXTERNAL__ (same scope).
//
// The file carries the relay transport (encrypted, base91) instead of the site. On first use it
// downloads the site's pack from the pack server through a relay, so the only traffic is the relay
// connection. Every few hours it asks again with the pack's ETag (an unchanged pack costs a 304);
// a newer one waits in the cache and is put in place on the next visit, before anything starts.
const EXTERNAL = JSON.parse(new TextDecoder().decode(unmask(unbase(B.x[0]), unbase(B.x[1])))); // { u: pack URL, a: API origin }
const CHECK_EVERY = 6 * 3600 * 1000;
const MAX_PACK = 96 * 1048576;
const within = (promise, ms, what) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(what + " timed out")), ms);
    promise.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
let transportClass = null;
const transport = async () => {
  if (transportClass) return transportClass;
  const parts = await gunzip(await decrypt(decode91(d.getElementById(B.ids.t).textContent), KEY));
  const split = 4 + new DataView(parts.buffer, parts.byteOffset).getUint32(0, true);
  let wasm = "";
  for (let i = split; i < parts.length; i += 32768) wasm += String.fromCharCode.apply(null, parts.subarray(i, i + 32768));
  const code = new TextDecoder().decode(parts.subarray(4, split)).replace(B.x[2], () => btoa(wasm));
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    transportClass = (await import(url)).default;
  } finally {
    URL.revokeObjectURL(url);
  }
  return transportClass;
};
const headerOf = (res, wanted) => {
  const list = Array.isArray(res.headers) ? res.headers : Object.entries(res.headers || {});
  const hit = list.find(([name]) => String(name).toLowerCase() === wanted);
  return hit ? [].concat(hit[1])[0] : null;
};
const drop = (res) => {
  try {
    res?.body?.cancel?.().catch(() => {});
  } catch {}
};

/** The pack through one relay: { bytes, etag }, or null when it hasn't changed since `known`. */
async function downloadVia(relayUrl, known, show) {
  const Transport = await transport();
  const client = new Transport({ wisp: relayUrl });
  await within(client.init(), 20000, "Connecting");
  let url = new URL(EXTERNAL.u);
  let res;
  for (let hop = 0; hop < 5; hop++) {
    res = await within(client.request(url, "GET", null, known ? [["if-none-match", known]] : [], undefined), 30000, "The request");
    const next = headerOf(res, "location");
    if (res.status < 300 || res.status > 399 || !next) break;
    drop(res);
    url = new URL(next, url);
  }
  if (known && res.status === 304) return drop(res), null;
  if (res.status !== 200) throw drop(res), new Error("the pack server answered " + res.status);
  const etag = headerOf(res, "etag") || "";
  if (known && etag === known) return drop(res), null;
  const length = Number(headerOf(res, "content-length")) || 0;
  const reader = new Response(res.body).body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const part = await within(reader.read(), 30000, "The download");
    if (part.done) break;
    chunks.push(part.value);
    got += part.value.length;
    if (got > MAX_PACK) throw new Error("the pack is larger than expected");
    show(length ? Math.min(99, Math.floor((got * 100) / length)) + "%" : (got / 1048576).toFixed(1) + " MB");
  }
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  if (length && bytes.length !== length) throw new Error("the download was cut short");
  return { bytes, etag };
}

/** Tries the picked relay first, then the rest. */
async function download(relay, known = "", quiet = false) {
  const show = quiet ? () => {} : (text) => say("Downloading... " + text);
  const first = await relay;
  const order = [first, ...[...RELAYS.p, ...RELAYS.f].filter((u) => u !== first)].slice(0, 5);
  let last = "no relays";
  for (const relayUrl of order) {
    try {
      if (!quiet) say("Connecting...");
      return await downloadVia(relayUrl, known, show);
    } catch (error) {
      last = String(error?.message || error);
    }
  }
  throw new Error("Could not download the site: " + last + ". Reload to try again.");
}

/** Unpacks a pack into a new cache, points the loader at it and drops the one before. */
async function installNew(home, bytes, etag) {
  const name = "sf" + [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const target = await caches.open(name);
  try {
    await install(target, bytes);
  } catch (error) {
    await caches.delete(name);
    throw error;
  }
  const before = await (await home.match(B.p + "/__cur"))?.text();
  await home.put(B.p + "/__cur", new Response(name));
  await home.put(B.p + "/__etag", new Response(etag));
  if (before) await caches.delete(before);
  try {
    localStorage.setItem(B.r + "t", String(Date.now())); // just downloaded: no check for a while
  } catch {}
  return name;
}

/** Makes sure a pack is in place; returns the cache it's in (also the loader's version). */
async function externalReady(home, relay) {
  const current = await (await home.match(B.p + "/__cur"))?.text();
  if (current && (await caches.has(current))) {
    const pending = await home.match(B.p + "/__pending");
    if (!pending) return current;
    say("Updating...");
    try {
      return await installNew(home, new Uint8Array(await pending.arrayBuffer()), (await (await home.match(B.p + "/__pending-etag"))?.text()) ?? "");
    } catch {
      return current;
    } finally {
      await home.delete(B.p + "/__pending");
      await home.delete(B.p + "/__pending-etag");
    }
  }
  const got = await download(relay);
  say("Unpacking...");
  return installNew(home, got.bytes, got.etag);
}

/** In the background, a while after starting: is there a newer pack? */
function later(home, relay) {
  setTimeout(async () => {
    try {
      const stamp = B.r + "t"; // also set by installNew()
      if (Date.now() - Number(localStorage.getItem(stamp) || 0) < CHECK_EVERY) return;
      if (await home.match(B.p + "/__pending")) return;
      const known = (await (await home.match(B.p + "/__etag"))?.text()) || "";
      if (!known) return;
      localStorage.setItem(stamp, String(Date.now()));
      const got = await download(relay, known, true);
      if (!got) return;
      await home.put(B.p + "/__pending-etag", new Response(got.etag));
      await home.put(B.p + "/__pending", new Response(got.bytes));
    } catch {}
  }, 20000);
}
