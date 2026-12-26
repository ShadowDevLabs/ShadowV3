// Finds the UI text in Shadow's own scripts, for the font cipher (fontcipher.mjs): string literals
// that go straight into the page as text (el.textContent = "Saved", innerHTML templates, a
// createTextNode, a comparison against an element's text). Each run of such text gets wrapped in
// U+E002 … U+E003; obfuscation.mjs swaps every marked run for its Coptic form, per seed. So the
// scripts ship already ciphered and the page never carries the table.
//
// Only what is certainly drawn as page text is marked. Anything missed stays real text, which the
// ciphered fonts still draw (they keep the real letters): a miss costs coverage, never rendering.

import { parse } from "acorn";

export const OPEN = "\uE002", CLOSE = "\uE003";
export const marked = /\uE002([^\uE003]*)\uE003/g;
const AD_CODE = /senty|aclib|colormagic|pp-ol|adsbygoogle/i;

const TEXT_PROPS = new Set(["textContent", "innerText"]);
const HTML_PROPS = new Set(["innerHTML", "outerHTML"]);
// Elements whose text is not drawn in the page's font (or is code, or form values).
const RAW = new Set(["script", "style", "textarea", "title", "svg", "math", "code", "pre", "kbd", "samp", "noscript"]);
// Attributes people read; their values in markup strings, and when a script sets them, are text too.
const ATTRS = new Set(["placeholder", "aria-label", "title", "alt"]);
const ATTR_PROPS = new Set(["placeholder", "ariaLabel", "title", "alt"]);
const ATTR_OPEN = /\s(?:placeholder|aria-label|title|alt)\s*=\s*["']$/i;
// document.title is drawn by the browser's own tab strip, which can't draw the cipher.
const PAGE_TITLE = /^(?:doc|document|ownerDocument|contentDocument)$/;
// An icon font's ligature names ("close", "home") must stay real.
const ICON_CLASS = /\bclass\s*=\s*["'][^"']*(?:material|symbol|icon-font|ligature)/i;
// CSS put into a <style> by script.
const CSS = /[{}][\s\S]*:|:[\s\S]*[{};]\s*$/;
const ESCAPE = /^\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/;

// Shadow's UI helpers (assets/js/ui.js): which arguments they draw as text. Matched by name in the
// unminified source, called bare or as a method (window.top.shadowUI.toast).
const HELPERS = {
  toast: [0],
  confirmDialog: [0, 1, { confirm: 1 }],
  confirmRemoval: [0, 1, 2],
  promptDialog: [0, { label: 1, confirm: 1 }],
};
// dialog({ title, message, confirm, cancel, fields: [{ label, options: [{ label }] }] })
const DIALOG = { title: 1, message: 1, confirm: 1, cancel: 1, label: 1, fields: 2, options: 2 };
// showMenu(x, y, [{ label, submenu: [...], controls: [{ label }] }])
const MENU = { label: 1, submenu: 2, controls: 2 };
// h(tag, props, ...children) / make(...): children are text, unless the tag's text isn't.
const BUILDERS = new Set(["h", "make"]);

const prop = (node) => node?.type === "MemberExpression" && !node.computed && node.property.type === "Identifier" ? node.property.name : undefined;
/** el.textContent, el.innerText, and either with .trim() / .toLowerCase() / … */
const readsText = (node) => {
  while (node?.type === "CallExpression" && /^(?:trim|trimStart|trimEnd|toLowerCase|toUpperCase)$/.test(prop(node.callee) ?? "")) node = node.callee.object;
  return TEXT_PROPS.has(prop(node));
};

/**
 * Raw source of a literal -> the same with its text runs marked. `state` carries HTML parsing
 * across the chunks of one template literal; null for plain text.
 */
function markRaw(raw, state) {
  let out = "", run = "", i = 0;
  const flush = () => {
    out += /[A-Za-z0-9]/.test(run) ? OPEN + run + CLOSE : run;
    run = "";
  };
  // One character of a tag. Only the values of ATTRS are text (state.attr).
  const inTag = (c) => {
    state.tag += c;
    if (state.quote) { if (c === state.quote) state.quote = null; }
    else if (c === '"' || c === "'") { state.quote = c; state.attr = !state.raw && ATTR_OPEN.test(state.tag); }
    else if (c === ">") {
      const m = state.tag.match(/^<(\/?)([a-zA-Z][\w-]*)/);
      if (m) {
        const name = m[2].toLowerCase();
        // An option without a value submits its text, so that stays real.
        const raw = RAW.has(name) || (name === "option" && !/\svalue\s*=/i.test(state.tag));
        if (m[1]) { if (state.raw === name) state.raw = null; }
        else if (!state.raw && raw && !state.tag.endsWith("/>")) state.raw = name;
        state.icon = !m[1] && ICON_CLASS.test(state.tag);
      }
      state.tag = null;
    }
  };
  while (i < raw.length) {
    const c = raw[i];
    if (c === "\\") { // an escape is never split, nor ciphered
      const e = raw.slice(i).match(ESCAPE)[0];
      flush(); out += e; i += e.length;
      // An escaped quote (in a "…" string of markup) can open or close an attribute.
      if (state?.tag != null && /^\\["']$/.test(e)) {
        if (state.attr && e[1] === state.quote) state.attr = false;
        inTag(e[1]);
      }
      continue;
    }
    if (!state) { run += c; i++; continue; }
    if (state.attr && c !== state.quote) { // a text attribute's value
      const e = c === "&" && raw.slice(i).match(/^&#?\w+;/)?.[0];
      if (e) { flush(); out += e; i += e.length; } else { run += c; i++; }
      continue;
    }
    if (state.attr) { flush(); state.attr = false; }
    if (state.tag !== null) { inTag(c); out += c; i++; continue; } // inside <…>
    if (c === "<") { flush(); state.tag = "<"; out += c; i++; continue; }
    if (state.raw || state.icon) { out += c; i++; continue; }
    if (c === "&") { // an entity stays as it is
      const e = raw.slice(i).match(/^&#?\w+;/)?.[0];
      if (e) { flush(); out += e; i += e.length; continue; }
    }
    run += c; i++;
  }
  flush();
  return out;
}

const htmlState = () => ({ tag: null, quote: null, raw: null, icon: false, attr: false });

/**
 * `code` with its UI strings marked. Returns the code unchanged if it doesn't parse (it is
 * minified esbuild output, so it does).
 */
export function markUiStrings(code) {
  let ast;
  try {
    ast = parse(code, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
  } catch {
    try { ast = parse(code, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true, allowReturnOutsideFunction: true }); }
    catch { return code; }
  }
  const edits = []; // [start, end, replacement]
  const seen = new Set();
  const literal = (node, html) => {
    if (seen.has(node)) return;
    if (node.type === "Literal" && typeof node.value === "string") {
      if (!html && CSS.test(node.value)) return;
      seen.add(node);
      const raw = code.slice(node.start + 1, node.end - 1);
      const next = markRaw(raw, html ? htmlState() : null);
      if (next !== raw) edits.push([node.start + 1, node.end - 1, next]);
    } else if (node.type === "TemplateLiteral") {
      if (!html && node.quasis.some((q) => CSS.test(q.value.cooked ?? ""))) return;
      seen.add(node);
      const state = html ? htmlState() : null;
      for (const q of node.quasis) {
        const raw = code.slice(q.start, q.end);
        const next = markRaw(raw, state);
        if (next !== raw) edits.push([q.start, q.end, next]);
      }
    }
  };
  // The literals an expression can evaluate to, through ?:, ||, ?? and +.
  const collect = (node, html) => {
    if (!node) return;
    switch (node.type) {
      case "Literal": case "TemplateLiteral": return literal(node, html);
      case "ConditionalExpression": collect(node.consequent, html); return collect(node.alternate, html);
      case "LogicalExpression": collect(node.left, html); return collect(node.right, html);
      case "BinaryExpression": if (node.operator === "+") { collect(node.left, html); collect(node.right, html); } return;
      case "SequenceExpression": return collect(node.expressions.at(-1), html);
      case "AssignmentExpression": return collect(node.right, html);
    }
  };
  const keyOf = (p) => p.type === "Property" && !p.computed && !p.method ? (p.key.type === "Identifier" ? p.key.name : p.key.value) : undefined;
  // An object literal whose listed keys are text (1) or lists of such objects (2).
  const fields = (node, spec) => {
    if (node?.type === "ArrayExpression") { for (const e of node.elements) fields(e, spec); return; }
    if (node?.type !== "ObjectExpression") return;
    for (const p of node.properties) {
      const kind = spec[keyOf(p)];
      if (kind === 1) collect(p.value, false);
      else if (kind === 2) fields(p.value, spec);
    }
  };
  const calleeName = (callee) => callee.type === "Identifier" ? callee.name : prop(callee);
  const visit = (node) => {
    switch (node.type) {
      case "AssignmentExpression": {
        const p = prop(node.left);
        if (node.operator === "=" || node.operator === "+=") {
          if (TEXT_PROPS.has(p)) collect(node.right, false);
          else if (HTML_PROPS.has(p)) collect(node.right, true);
          else if (ATTR_PROPS.has(p) && !(p === "title" && PAGE_TITLE.test(calleeName(node.left.object) ?? ""))) collect(node.right, false);
        }
        break;
      }
      case "CallExpression": {
        const p = prop(node.callee);
        const name = calleeName(node.callee), args = node.arguments;
        if (p === "insertAdjacentHTML") collect(args[1], true);
        else if (p === "createTextNode") collect(args[0], false);
        else if (p === "setAttribute" && args[0]?.type === "Literal" && ATTRS.has(String(args[0].value).toLowerCase())) collect(args[1], false);
        else if (Object.hasOwn(HELPERS, name)) HELPERS[name].forEach((spec, i) => (typeof spec === "number" ? collect(args[spec], false) : fields(args[i], spec)));
        else if (name === "dialog" && node.callee.type === "Identifier") fields(args[0], DIALOG);
        else if (name === "showMenu") fields(args[2], MENU);
        else if (BUILDERS.has(name) && node.callee.type === "Identifier" && args.length > 2) {
          const tag = args[0]?.type === "Literal" ? String(args[0].value).toLowerCase() : "";
          if (!RAW.has(tag)) for (const child of args.slice(2)) collect(child, false);
        }
        break;
      }
      case "BinaryExpression":
        if (/^[!=]==?$/.test(node.operator)) {
          if (readsText(node.left)) collect(node.right, false);
          else if (readsText(node.right)) collect(node.left, false);
        }
        break;
      case "ObjectExpression": { // a menu item built ahead of showMenu: { label, onclick } / { label, submenu }
        const keys = node.properties.map(keyOf);
        if (keys.includes("label") && (keys.includes("onclick") || keys.includes("submenu"))) fields(node, MENU);
        break;
      }
      case "Property": { // Object.assign(el, { textContent: "…" }), el("div", { innerHTML: `…` })
        const key = node.computed ? undefined : node.key.type === "Identifier" ? node.key.name : node.key.value;
        if (!node.method && (TEXT_PROPS.has(key) || key === "placeholder" || key === "ariaLabel" || key === "aria-label")) collect(node.value, false);
        else if (!node.method && HTML_PROPS.has(key)) collect(node.value, true);
        break;
      }
    }
    for (const key in node) {
      const child = node[key];
      if (key === "type" || key === "start" || key === "end" || !child || typeof child !== "object") continue;
      if (Array.isArray(child)) { for (const c of child) if (c && typeof c.type === "string") visit(c); }
      else if (typeof child.type === "string") visit(child);
    }
  };
  visit(ast);
  if (!edits.length) return code;
  edits.sort((a, b) => a[0] - b[0]);
  let out = "", at = 0;
  for (const [start, end, text] of edits) { out += code.slice(at, start) + text; at = end; }
  return out + code.slice(at);
}

/** Inline scripts of an HTML page, marked the same way. */
export function markHtmlScripts(html) {
  return html.replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/gi, (m, open, attrs, body, close) => {
    const type = attrs.match(/\btype=["']?([^"'\s>]+)/i)?.[1];
    const isJs = !type || /^(?:module|text\/javascript)$/i.test(type);
    // Ad partners' inline code is theirs: never touched.
    if (/\bsrc=/i.test(attrs) || !isJs || !body.trim() || AD_CODE.test(body)) return m;
    return open + markUiStrings(body) + close;
  });
}
