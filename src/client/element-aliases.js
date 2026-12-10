// Stable custom-element aliases for proxy pages. Random per frame, never per occurrence:
// every parser, DOM API, selector and stylesheet in that frame sees the same mapping.

export const ALIASED_TAGS = Object.freeze(["yt-icon", "ytd-searchbox", "ytd-miniplayer"]);
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

function randomSeed() {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hash(text) {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, "0");
}

function quoted(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i++] === quote) break;
  }
  return i;
}

function comment(text, start) {
  const end = text.indexOf("*/", start + 2);
  return end < 0 ? text.length : end + 2;
}

function bracketEnd(text, start) {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '"' || text[i] === "'") i = quoted(text, i);
    else if (text.startsWith("/*", i)) i = comment(text, i);
    else if (text[i++] === "]") break;
  }
  return i;
}

function braceEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'") i = quoted(text, i) - 1;
    else if (text.startsWith("/*", i)) i = comment(text, i) - 1;
    else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i;
  }
  return text.length - 1;
}

/** Rewrite type selectors only; classes, IDs, attribute values and quoted text are untouched. */
export function rewriteSelector(input, aliases) {
  const text = String(input);
  let out = "";
  let i = 0;
  let typePosition = true;

  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = quoted(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const end = comment(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (c === "[") {
      const end = bracketEnd(text, i);
      out += text.slice(i, end);
      i = end;
      typePosition = false;
      continue;
    }
    if (c === ":") {
      out += c;
      i++;
      if (text[i] === ":") out += text[i++];
      typePosition = false;
      continue;
    }
    if (c === "(") {
      out += c;
      i++;
      typePosition = true;
      continue;
    }
    if (c === ")") {
      out += c;
      i++;
      typePosition = false;
      continue;
    }
    if (/[\s,>+~|]/.test(c)) {
      out += c;
      i++;
      typePosition = true;
      continue;
    }
    if (c === "." || c === "#") {
      out += c;
      i++;
      typePosition = false;
      continue;
    }
    if (/[A-Za-z_-]/.test(c)) {
      let end = i + 1;
      while (end < text.length && /[A-Za-z0-9_-]/.test(text[end])) end++;
      const name = text.slice(i, end);
      // A name followed by | is a namespace prefix, not the element name.
      out += typePosition && aliases[name] && text[end] !== "|" ? aliases[name] : name;
      i = end;
      typePosition = false;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Rewrite selectors in style rules, including nested group at-rules. Declaration bodies stay verbatim. */
export function rewriteCss(input, aliases) {
  const text = String(input);
  let out = "";
  let cursor = 0;
  let i = 0;

  while (i < text.length) {
    if (text[i] === '"' || text[i] === "'") {
      i = quoted(text, i);
      continue;
    }
    if (text.startsWith("/*", i)) {
      i = comment(text, i);
      continue;
    }
    if (text[i] !== "{") {
      i++;
      continue;
    }

    const preludeStart = Math.max(text.lastIndexOf("}", i - 1), text.lastIndexOf(";", i - 1)) + 1;
    const end = braceEnd(text, i);
    let prelude = text.slice(preludeStart, i);
    let body = text.slice(i + 1, end);
    const atRule = /^@([\w-]+)/.exec(prelude.trim())?.[1]?.toLowerCase();

    if (!atRule) prelude = rewriteSelector(prelude, aliases);
    else if (["media", "supports", "layer", "container", "document"].includes(atRule)) body = rewriteCss(body, aliases);
    else if (atRule === "scope") prelude = rewriteSelector(prelude, aliases);

    out += text.slice(cursor, preludeStart) + prelude + "{" + body + "}";
    cursor = end + 1;
    i = end + 1;
  }
  return out + text.slice(cursor);
}

export class ElementAliases {
  constructor(seed = randomSeed()) {
    this.seed = seed;
    this.forward = Object.create(null);
    this.reverse = Object.create(null);
    for (let i = 0; i < ALIASED_TAGS.length; i++) {
      const tag = ALIASED_TAGS[i];
      const alias = `x-${hash(`${seed}:${tag}`)}-${String.fromCharCode(97 + i)}`;
      this.forward[tag] = alias;
      this.reverse[alias] = tag;
    }
    this.clients = new WeakSet();
  }

  alias(name) {
    return this.forward[String(name).toLowerCase()] ?? String(name);
  }

  unalias(name) {
    if (name == null) return name;
    const value = String(name);
    const original = this.reverse[value.toLowerCase()];
    if (!original) return value;
    return value === value.toUpperCase() ? original.toUpperCase() : original;
  }

  selector(value) {
    return rewriteSelector(value, this.forward);
  }

  css(value) {
    return rewriteCss(value, this.forward);
  }

  restoreHtml(value) {
    let html = String(value);
    for (const [alias, original] of Object.entries(this.reverse)) {
      html = html.replace(new RegExp(`(<\\/?)${alias}(?=[\\s>/])`, "g"), `$1${original}`);
    }
    return html;
  }

  /** Scramjet's parsed HTML tree: renaming node.name also renames its closing tag on render. */
  rewriteRoot({ root }) {
    const visit = (node) => {
      if (node.name && this.forward[node.name]) node.name = this.forward[node.name];
      if (node.name === "style") {
        for (let i = 0; i < (node.children?.length ?? 0); i++) {
          const child = node.children[i];
          if (child.type === "text" && typeof child.data === "string") child.data = this.css(child.data);
        }
      }
      for (let i = 0; i < (node.children?.length ?? 0); i++) visit(node.children[i]);
    };
    visit(root);
  }

  rewriteResponse(ctx, props) {
    const response = props?.response;
    if (typeof response?.body !== "string") return;
    const contentType = response.headers?.get?.("content-type") ?? "";
    const cssUrl = String(ctx?.parsed?.url?.pathname ?? "").endsWith(".css");
    if (!/text\/css/i.test(contentType) && !cssUrl) return;
    response.body = this.css(response.body);
    response.headers?.delete?.("content-length");
  }

  installDom(client) {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    if (!client?.Proxy || !client?.Trap) return;

    const apply = (path, handler) => {
      try {
        client.Proxy(path, {
          apply(ctx) {
            const result = handler(ctx);
            if (result !== undefined) ctx.return(result);
          },
        });
      } catch (error) {
        console.warn(`[element-aliases] unable to hook ${path}`, error);
      }
    };
    const trap = (path, handler) => {
      try {
        client.Trap(path, { get: handler });
      } catch (error) {
        console.warn(`[element-aliases] unable to read ${path}`, error);
      }
    };
    const firstTag = (ctx) => { ctx.args[0] = this.alias(ctx.args[0]); };
    const firstSelector = (ctx) => { ctx.args[0] = this.selector(ctx.args[0]); };
    const firstCss = (ctx) => { ctx.args[0] = this.css(ctx.args[0]); };

    for (const path of ["define", "get", "whenDefined"]) apply(`CustomElementRegistry.prototype.${path}`, firstTag);
    apply("CustomElementRegistry.prototype.getName", (ctx) => this.unalias(ctx.call()));
    apply("Document.prototype.createElement", firstTag);
    apply("Document.prototype.createElementNS", (ctx) => {
      if (ctx.args[0] == null || ctx.args[0] === HTML_NAMESPACE) ctx.args[1] = this.alias(ctx.args[1]);
    });

    for (const owner of ["Document", "DocumentFragment", "Element", "ShadowRoot"]) {
      apply(`${owner}.prototype.querySelector`, firstSelector);
      apply(`${owner}.prototype.querySelectorAll`, firstSelector);
    }
    for (const name of ["matches", "closest", "webkitMatchesSelector"]) apply(`Element.prototype.${name}`, firstSelector);
    for (const owner of ["Document", "Element"]) apply(`${owner}.prototype.getElementsByTagName`, firstTag);
    for (const owner of ["Document", "Element"]) apply(`${owner}.prototype.getElementsByTagNameNS`, (ctx) => {
      if (ctx.args[0] == null || ctx.args[0] === HTML_NAMESPACE) ctx.args[1] = this.alias(ctx.args[1]);
    });

    for (const name of ["replace", "replaceSync", "insertRule"]) apply(`CSSStyleSheet.prototype.${name}`, firstCss);
    apply("CSSStyleSheet.prototype.addRule", firstSelector);
    apply("XMLSerializer.prototype.serializeToString", (ctx) => this.restoreHtml(ctx.call()));

    for (const path of ["Node.prototype.nodeName", "Element.prototype.localName", "Element.prototype.tagName"]) {
      trap(path, (ctx) => this.unalias(ctx.get()));
    }
    for (const path of ["Element.prototype.innerHTML", "Element.prototype.outerHTML", "ShadowRoot.prototype.innerHTML"]) {
      trap(path, (ctx) => this.restoreHtml(ctx.get()));
    }
  }
}

/** Install once per controller frame, then once before each document client's own hooks run. */
export function installElementAliases(plugin, frame, seed) {
  const aliases = new ElementAliases(seed);
  plugin.tap(frame.fetchHandler.hooks.rewriter.html.pre, (ctx) => aliases.rewriteRoot(ctx));
  plugin.tap(frame.hooks.fetch.response, (ctx, props) => aliases.rewriteResponse(ctx, props));
  plugin.tap(frame.hooks.init.pre, (ctx) => {
    const client = ctx?.client;
    if (!client) return;
    plugin.tap(client.hooks.rewriter.html.pre, (html) => aliases.rewriteRoot(html));
    aliases.installDom(client);
  });
  return aliases;
}
