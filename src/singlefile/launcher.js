// Single-file CDN build: a launcher (scripts/singlefile.mjs --cdn). A small file for any host that
// frames the site from the jsDelivr folder it was uploaded to. It loads a pointer script from that
// folder, which names the current build, so one upload replaces the site for every launcher.
// __SF_LAUNCH__ = { f: frame id, m: note id, u: [masked folder, mask], s: pointer file, k: callback, t: message key }
(() => {
  const L = __SF_LAUNCH__;
  const d = document;
  const XHTML = "http://www.w3.org/1999/xhtml";
  const frame = d.getElementById(L.f);
  const note = d.getElementById(L.m);
  const unbase = (text) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
  const mask = unbase(L.u[1]);
  const folder = new TextDecoder().decode(unbase(L.u[0]).map((b, i) => b ^ mask[i % mask.length]));
  const fail = (text) => {
    note.textContent = text;
    note.style.display = "block";
  };
  self[L.k] = (app) => {
    frame.src = folder + app + location.search + location.hash;
  };
  // The site can't reach this page (another origin), so it posts its title and icon.
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const value = event.data?.[L.t];
    if (!Array.isArray(value)) return;
    const [title, icon] = value;
    if (typeof title === "string" && title) d.title = title;
    if (typeof icon !== "string" || !/^(https:|data:image\/)/.test(icon)) return;
    let link = d.querySelector('link[rel~="icon"]');
    if (!link) {
      let head = d.getElementsByTagNameNS(XHTML, "head")[0];
      if (!head) head = d.documentElement.insertBefore(d.createElementNS(XHTML, "head"), d.documentElement.firstChild);
      link = head.appendChild(d.createElementNS(XHTML, "link"));
      link.setAttribute("rel", "icon");
    }
    link.removeAttribute("type");
    link.setAttribute("href", icon);
  });
  const script = d.createElementNS(XHTML, "script");
  // The hour in the query: jsDelivr's copy updates within a day or on a purge; browsers don't hold it longer than an hour.
  script.src = folder + L.s + "?" + Math.floor(Date.now() / 3.6e6);
  script.onerror = () => fail("Could not load. Check your connection and reload.");
  (d.getElementsByTagNameNS(XHTML, "body")[0] ?? d.documentElement).appendChild(script);
})();
