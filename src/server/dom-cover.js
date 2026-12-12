// Inlined first into every real shell page (obfuscation.mjs). Scripts in the page's own JS world that read
// the whole document (outerHTML, innerHTML, innerText, textContent, getHTML, XMLSerializer on <html>,
// <head>, <body> or the document) get the educational decoy (decoy.html) instead. Only reads of those
// nodes change, and setters are untouched, so Shadow's own code works as before.
// Extension content scripts run in an isolated JS world with their own prototypes: this cannot reach them.
(function () {
  // Old browsers without these keep plain reads rather than throwing.
  if (typeof Proxy !== "function" || typeof Reflect !== "object" || !window.fetch || !window.DOMParser || !window.XMLSerializer) return;
  var doc = document, cover = null;
  // The URL without X-Requested-With answers with the decoy. Until it arrives (a few ms) reads are real.
  fetch(location.href, { credentials: "same-origin", cache: "no-store" })
    .then(function (r) { return r.ok ? r.text() : null; })
    .then(function (html) {
      if (!html || html.indexOf("X-Requested-With") < 0) return; // not the decoy: leave reads alone
      var d = new DOMParser().parseFromString(html, "text/html");
      var swap = d.querySelector("script"); // the decoy's swap loader: a reader should not see it
      if (swap) swap.remove();
      cover = d;
    })
    .catch(function () {});
  var twin = function (n) {
    if (!cover) return null;
    return n === doc.documentElement ? cover.documentElement : n === doc.head ? cover.head : n === doc.body ? cover.body : n === doc ? cover : null;
  };
  // A Proxy keeps the native function's name and "[native code]" source.
  var wrap = function (fn, arg) {
    return new Proxy(fn, {
      apply: function (f, self, args) {
        if (arg) { var t = twin(args[0]); if (t) { args = Array.prototype.slice.call(args); args[0] = t; } return Reflect.apply(f, self, args); }
        return Reflect.apply(f, twin(self) || self, args);
      },
    });
  };
  [[Element.prototype, "outerHTML"], [Element.prototype, "innerHTML"], [HTMLElement.prototype, "innerText"], [HTMLElement.prototype, "outerText"], [Node.prototype, "textContent"]].forEach(function (p) {
    var desc = Object.getOwnPropertyDescriptor(p[0], p[1]);
    if (!desc || !desc.get) return;
    desc.get = wrap(desc.get);
    Object.defineProperty(p[0], p[1], desc);
  });
  if (Element.prototype.getHTML) Element.prototype.getHTML = wrap(Element.prototype.getHTML);
  XMLSerializer.prototype.serializeToString = wrap(XMLSerializer.prototype.serializeToString, true);
})();
