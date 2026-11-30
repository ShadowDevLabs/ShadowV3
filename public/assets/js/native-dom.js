// The shell's own DOM methods, for reading and changing proxied documents.
//
// A proxied page can replace the methods in its own realm. Roblox's login page wraps querySelector
// and getElementById and reads new Error().stack on each call, so every time Shadow looked up a
// favicon or its dark-mode stylesheet, the page's bot detection saw a script it doesn't know reach
// into the DOM. Calling this window's built-ins on the frame's nodes runs the browser's own code
// (same-origin, so it works across the two realms) and leaves nothing for the page to see.
const D = Document.prototype;
const E = Element.prototype;
const N = Node.prototype;
const getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
const nodeType = getter(N, "nodeType");
const docTitle = getter(D, "title");
const docHead = getter(D, "head");
const docRoot = getter(D, "documentElement");

/** root.querySelector(selector), for a Document or an Element. */
export const qs = (root, selector) => (nodeType.call(root) === 9 ? D.querySelector : E.querySelector).call(root, selector);
export const byId = (doc, id) => D.getElementById.call(doc, id);
export const create = (doc, tag) => D.createElement.call(doc, tag);
export const titleOf = (doc) => docTitle.call(doc);
export const headOf = (doc) => docHead.call(doc);
export const rootOf = (doc) => docRoot.call(doc);
export const append = (parent, child) => E.append.call(parent, child);
export const remove = (el) => E.remove.call(el);
