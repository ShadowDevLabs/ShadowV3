// Font cipher: page text is served as Coptic letters (a->ⲭ, A->Ⲭ, ...). Each web font is re-served
// under its own name with Coptic code points mapped to the real glyphs. People see normal text; scrapers,
// filters and copy/paste get Coptic. Only the character map grows, so real letters (page titles, user
// input, anything a script adds) still draw normally. Everything happens here, at build time: the HTML's
// text, the UI strings in Shadow's scripts (obfuscation.mjs marks them) and every face that text can be
// drawn in (upright, italic, Shadow Mono). Nothing in the page knows the table.

import { readFileSync } from "node:fs";

// The web fonts the pages load from Google Fonts, as Google serves them (fonts/<Name>-<weight>.ttf).
// Add a family or weight here and in fonts/ when a page starts loading it.
const FONTS = {
  "Poppins": [100, 200, 300, 400, 500, 600, 700, 800, 900],
  "Roboto": [300, 400, 700],
  "DM Sans": [400, 500],
  "Open Sans": [400],
  "Rubik": [400],
  "Bebas Neue": [400],
};
// Italic faces (fonts/<Name>-<weight>i.ttf), declared for every page that loads the family. Without them
// the browser slants the upright face, which also works, but these are the real italics.
const ITALIC = { "Poppins": [100, 200, 300, 400, 500, 600, 700, 800, 900] };
// Shadow's own monospace (JetBrains Mono, OFL), first in every monospace stack the shell's CSS uses
// for UI text: a system monospace font has no Coptic letters to draw them with.
export const MONO = "Shadow Mono";
const MONO_FILE = "JetBrainsMono", MONO_WEIGHTS = [400, 700];
const fontKey = (family, weight, italic = false) => `${family.replaceAll(" ", "")}-${weight}${italic ? "i" : ""}`;
const fontFile = (family, weight, italic) => fontKey(family === MONO ? MONO_FILE : family, weight, italic);

/** family -> upright weights, for every Google Fonts family the page (and its CSS) loads that we have. */
export function pageFonts(text) {
  const found = new Map();
  for (const [, name, spec = ""] of text.replaceAll("&amp;", "&").matchAll(/family=([^:&"')\s]+)(?::([^&"')\s]*))?/g)) {
    const family = decodeURIComponent(name.replaceAll("+", " "));
    if (!FONTS[family]) continue;
    const ital = spec.match(/^ital,wght@([\d,;.]+)/);
    const weights = ital ? ital[1].split(";").filter((p) => p.startsWith("0,")).map((p) => +p.slice(2))
      : spec.match(/^wght@([\d;]+)/)?.[1].split(";").map(Number) ?? [400];
    found.set(family, [...new Set([...(found.get(family) ?? []), ...weights.filter((w) => FONTS[family].includes(w))])]);
  }
  return found;
}
const LOWER = "abcdefghijklmnopqrstuvwxyz", DIGITS = "0123456789";
const COPTIC = 0x2c80; // 50 case pairs: U+2C80 Ⲁ / U+2C81 ⲁ, U+2C82 / U+2C83, …

/**
 * Real character -> the Coptic one it's served as. Each letter gets a seeded case pair so
 * text-transform still works; digits too. `random(label)` is 32 bits.
 */
export function cipherTable(random) {
  const pairs = [...Array(50).keys()];
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = random(`pair${i}`) % (i + 1);
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  const table = {};
  [...LOWER, ...DIGITS].forEach((c, i) => {
    const lower = String.fromCodePoint(COPTIC + 2 * pairs[i] + 1);
    table[c] = lower;
    if (LOWER.includes(c)) table[c.toUpperCase()] = lower.toUpperCase();
  });
  return table;
}

/** Code point -> glyph id, from the font's Unicode cmap (format 12 or 4). */
export function readCmap(font, cmap) {
  let best;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const rec = cmap + 4 + i * 8, platform = font.readUInt16BE(rec), encoding = font.readUInt16BE(rec + 2);
    const sub = cmap + font.readUInt32BE(rec + 4), format = font.readUInt16BE(sub);
    if (format === 12 && (platform === 0 || encoding === 10)) { best = sub; break; } // full Unicode wins
    if (format === 4 && (platform === 0 || (platform === 3 && encoding === 1))) best ??= sub;
  }
  if (best === undefined) throw new Error("font has no Unicode cmap");
  const map = new Map();
  if (font.readUInt16BE(best) === 12) {
    for (let g = 0; g < font.readUInt32BE(best + 12); g++) {
      const o = best + 16 + g * 12, start = font.readUInt32BE(o), gid = font.readUInt32BE(o + 8);
      for (let c = start; c <= font.readUInt32BE(o + 4); c++) map.set(c, gid + c - start);
    }
    return map;
  }
  const segX2 = font.readUInt16BE(best + 6);
  const ends = best + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
  for (let s = 0; s < segX2; s += 2) {
    const start = font.readUInt16BE(starts + s), end = font.readUInt16BE(ends + s);
    const delta = font.readUInt16BE(deltas + s), range = font.readUInt16BE(ranges + s);
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let gid = range ? font.readUInt16BE(ranges + s + range + (c - start) * 2) : c;
      if (range && gid === 0) continue;
      gid = (gid + delta) & 0xffff;
      if (gid) map.set(c, gid);
    }
  }
  return map;
}

/** A cmap table holding one format-4 subtable, for Unicode and Windows BMP. */
function writeCmap(map) {
  const segments = [];
  for (const c of [...map.keys()].filter((c) => c < 0xffff).sort((a, b) => a - b)) {
    const last = segments.at(-1), gid = map.get(c);
    if (last && c === last.end + 1 && gid - c === last.gid - last.start) last.end = c;
    else segments.push({ start: c, end: c, gid });
  }
  segments.push({ start: 0xffff, end: 0xffff, gid: 0 }); // the required last segment
  const n = segments.length, length = 16 + n * 8;
  if (length > 0xffff) throw new Error("cmap too large for format 4");
  const out = Buffer.alloc(20 + length);
  out.writeUInt16BE(2, 2); // version 0, two encoding records sharing the subtable
  out.writeUInt16BE(0, 4); out.writeUInt16BE(3, 6); out.writeUInt32BE(20, 8);
  out.writeUInt16BE(3, 12); out.writeUInt16BE(1, 14); out.writeUInt32BE(20, 16);
  const sub = out.subarray(20), power = 2 ** Math.floor(Math.log2(n));
  sub.writeUInt16BE(4, 0); sub.writeUInt16BE(length, 2); sub.writeUInt16BE(n * 2, 6);
  sub.writeUInt16BE(power * 2, 8); sub.writeUInt16BE(Math.log2(power), 10); sub.writeUInt16BE((n - power) * 2, 12);
  segments.forEach((s, i) => {
    sub.writeUInt16BE(s.end, 14 + i * 2);
    sub.writeUInt16BE(s.start, 16 + n * 2 + i * 2);
    sub.writeUInt16BE((s.gid - s.start) & 0xffff, 16 + n * 4 + i * 2); // idRangeOffset stays 0
  });
  return out;
}

const checksum = (buf, at, length) => {
  let sum = 0;
  for (let i = at; i < at + length; i += 4) sum = (sum + buf.readUInt32BE(i)) >>> 0;
  return sum;
};

/** The font with `table`'s code points added, drawing the glyphs of the characters they stand for. */
export function cipherFont(font, table) {
  const count = font.readUInt16BE(4), tables = [];
  for (let i = 0; i < count; i++) {
    const rec = 12 + i * 16, offset = font.readUInt32BE(rec + 8);
    tables.push({ tag: font.toString("latin1", rec, rec + 4), data: font.subarray(offset, offset + font.readUInt32BE(rec + 12)) });
  }
  const cmap = tables.find((t) => t.tag === "cmap");
  const map = readCmap(cmap.data, 0), swapped = new Map(map);
  for (const [real, shown] of Object.entries(table)) {
    const gid = map.get(real.codePointAt(0));
    if (gid === undefined) continue;
    swapped.set(shown.codePointAt(0), gid);
    if (DIGITS.includes(real)) swapped.set(shown.toUpperCase().codePointAt(0), gid);
  }
  cmap.data = writeCmap(swapped);

  const pad = (n) => (n + 3) & ~3;
  const out = Buffer.alloc(tables.reduce((size, t) => size + pad(t.data.length), 12 + count * 16));
  font.copy(out, 0, 0, 12);
  let at = 12 + count * 16, head;
  tables.forEach((t, i) => {
    const rec = 12 + i * 16;
    t.data.copy(out, at);
    if (t.tag === "head") { head = at; out.writeUInt32BE(0, at + 8); } // checkSumAdjustment is set last
    out.write(t.tag, rec, "latin1");
    out.writeUInt32BE(checksum(out, at, pad(t.data.length)), rec + 4);
    out.writeUInt32BE(at, rec + 8);
    out.writeUInt32BE(t.data.length, rec + 12);
    at += pad(t.data.length);
  });
  out.writeUInt32BE((0xb1b0afba - checksum(out, 0, out.length)) >>> 0, head + 8);
  return out;
}

// One HTML token: a comment, an element whose text must stay real (raw text, code, SVG) taken whole,
// a tag, or a run of text. <title> is raw too, unless the page's title is only drawn by Shadow's tab strip.
const tokenizer = (raw) => new RegExp(String.raw`<!--[\s\S]*?-->|<(${raw})\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|<`, "y");
const RAW_TAGS = "script|style|textarea|svg|math|code|pre|kbd|samp|noscript";
const htmlToken = tokenizer(`${RAW_TAGS}|title`), framedToken = tokenizer(RAW_TAGS);
// Attributes people read (placeholders, labels, tooltips, alt text), ciphered like the page text.
const TEXT_ATTR = /(\s(?:placeholder|aria-label|title|alt)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
// The browser draws placeholders and options in the control's own font (a system one unless told),
// and native tooltips always in a system one: controls inherit the page font, and a tooltip drawn in
// it replaces the native one. On Apple platforms a select's list opens in a native popup, also in a
// system font (iOS: a picker wheel), unless it's appearance: base-select; there a list in the page takes its place.
// The script only moves text around; it knows nothing of the table.
const CONTROLS = ":where(input,textarea,select){font-family:inherit}";
const TOOLTIP = `(()=>{let n,t,v,d;const hide=()=>{clearTimeout(t);if(n&&v!=null&&!n.hasAttribute("title"))n.setAttribute("title",v);d?.remove();n=v=d=null};` +
  `addEventListener("mouseover",e=>{const o=e.target.closest?.("[title]");if(o===n||o?.tagName==="IFRAME")return;hide();if(!o)return;n=o;` +
  `setTimeout(()=>{if(n!==o)return;v=o.getAttribute("title");o.removeAttribute("title");if(!v)return;` +
  `t=setTimeout(()=>{const r=o.getBoundingClientRect();d=document.createElement("div");d.textContent=v;` +
  `d.style.cssText="position:fixed;z-index:2147483647;pointer-events:none;max-width:320px;padding:4px 8px;border-radius:4px;background:#222;color:#fff;font-size:12px;white-space:pre-line";` +
  `document.body.append(d);d.style.left=Math.max(4,Math.min(r.left,innerWidth-d.offsetWidth-4))+"px";` +
  `d.style.top=(r.bottom+6+d.offsetHeight>innerHeight?r.top-d.offsetHeight-6:r.bottom+6)+"px"},500)})},true);` +
  `for(const k of["mousedown","scroll","blur"])addEventListener(k,hide,true);addEventListener("mouseout",e=>e.relatedTarget||hide())})();`;
const PICKER = `(()=>{if(!/Mac|iPhone|iPad|iPod/.test(navigator.platform))return;let l;` +
  `const open=s=>{if(l||s.disabled||s.multiple||s.size>1||getComputedStyle(s).appearance==="base-select")return false;` +
  `const r=s.getBoundingClientRect(),c=getComputedStyle(s),b=l=document.createElement("div"),opts=[...s.options];let i=Math.max(0,s.selectedIndex),shut=false;` +
  `b.setAttribute("role","listbox");b.setAttribute("aria-label",s.getAttribute("aria-label")||"");` +
  `b.style.cssText="position:fixed;z-index:2147483647;box-sizing:border-box;overflow:auto;max-height:50vh;max-width:calc(100vw - 8px);padding:4px;border:1px solid #8886;border-radius:8px;box-shadow:0 8px 24px #0006";` +
  `Object.assign(b.style,{fontFamily:c.fontFamily,fontSize:c.fontSize,color:c.color,background:c.backgroundColor==="rgba(0, 0, 0, 0)"?"Canvas":c.backgroundColor,minWidth:r.width+"px"});` +
  `const items=opts.map((o,k)=>{const d=document.createElement("div");d.setAttribute("role","option");d.tabIndex=-1;d.textContent=o.text;` +
  `d.setAttribute("aria-selected",k===s.selectedIndex);d.style.cssText="padding:8px 10px;border-radius:5px;cursor:default;white-space:nowrap;outline:none";` +
  `if(o.disabled){d.setAttribute("aria-disabled","true");d.style.opacity=".5"}d.onclick=()=>o.disabled||done(k);b.append(d);return d});` +
  `const go=k=>{i=Math.max(0,Math.min(items.length-1,k));items.forEach((d,j)=>d.style.background=j===i?"#8884":"");items[i]?.focus()};` +
  `const done=k=>{if(shut)return;shut=true;if(k!=null&&k!==s.selectedIndex){s.selectedIndex=k;` +
  `s.dispatchEvent(new Event("input",{bubbles:true}));s.dispatchEvent(new Event("change",{bubbles:true}))}` +
  `removeEventListener("scroll",away,true);removeEventListener("pointerdown",away,true);b.remove();l=null;s.focus({preventScroll:true})};` +
  `const away=e=>b.contains(e.target)||done();` +
  `b.addEventListener("keydown",e=>{const k={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1,PageDown:i+8,PageUp:i-8}[e.key];` +
  `if(k!=null){e.preventDefault();go(k)}else if(e.key==="Enter"||e.key===" "){e.preventDefault();opts[i]?.disabled||done(i)}` +
  `else if(e.key==="Escape"){e.preventDefault();done()}else if(e.key==="Tab")done(i)});` +
  `b.addEventListener("pointermove",e=>{const k=items.indexOf(e.target.closest?.("[role=option]"));if(k>=0&&k!==i)go(k)});` +
  `document.body.append(b);b.style.left=Math.max(4,Math.min(r.left,innerWidth-b.offsetWidth-4))+"px";` +
  `b.style.top=(r.bottom+4+b.offsetHeight>innerHeight?Math.max(4,r.top-4-b.offsetHeight):r.bottom+4)+"px";` +
  `addEventListener("scroll",away,true);addEventListener("pointerdown",away,true);go(i);return true};` +
  // A tap opens iOS's picker wheel unless its touchend is cancelled (a scroll's isn't cancelable).
  `addEventListener("touchend",e=>{const s=e.target;if(e.cancelable&&s.tagName==="SELECT"&&open(s))e.preventDefault()},{capture:true,passive:false});` +
  `addEventListener("mousedown",e=>{const s=e.target;if(e.button===0&&s.tagName==="SELECT"&&open(s))e.preventDefault()},true);` +
  `addEventListener("keydown",e=>{const s=e.target;if(s.tagName==="SELECT"&&!e.altKey&&!e.metaKey&&[" ","Enter","ArrowUp","ArrowDown"].includes(e.key)&&open(s))e.preventDefault()},true)})();`;
const SCRIPT = `<script>${TOOLTIP}${PICKER}</script>`;

/**
 * Takes `table` from cipherTable. Returns the ciphered fonts (key -> TTF), encoders, and a function
 * that swaps a page's text and declares the fonts, given each font's URL and the page's CSS.
 */
export function createFontCipher(table) {
  const fonts = new Map();
  const load = (family, weights, italic = false) => {
    for (const w of weights)
      fonts.set(fontKey(family, w, italic), cipherFont(readFileSync(new URL(`./fonts/${fontFile(family, w, italic)}.ttf`, import.meta.url)), table));
  };
  for (const [family, weights] of Object.entries(FONTS)) load(family, weights);
  for (const [family, weights] of Object.entries(ITALIC)) load(family, weights, true);
  load(MONO, MONO_WEIGHTS);
  const encode = (text) => text.replace(/&#?\w+;|[A-Za-z0-9]/g, (m) => table[m] ?? m); // entities stay as they are
  /** Plain text (no entities): what obfuscation.mjs puts in place of a marked UI string. */
  const encodeText = (text) => text.replace(/[A-Za-z0-9]/g, (c) => table[c]);

  const cipherAttrs = (tag) => tag.replace(TEXT_ATTR, (m, name, dq, sq) => (dq !== undefined ? `${name}"${encode(dq)}"` : `${name}'${encode(sq)}'`));
  /** `title`: also cipher <title>, for pages only ever shown framed in Shadow's tabs (never the browser's tab strip). */
  const render = (html, fontUrl, css = "", { title = false } = {}) => {
    const loaded = pageFonts(html + css);
    if (!loaded.size) return html; // no text on this page is drawn in a font we cipher
    let out = "";
    const token = title ? framedToken : htmlToken;
    token.lastIndex = 0;
    for (let m; (m = token.exec(html)); ) {
      let tag = m[0];
      if (tag[0] !== "<") { out += encode(tag); continue; }
      // An option without a value submits its text: keep that real before the text is ciphered.
      if (/^<option\b/i.test(tag) && !/\svalue\s*=/i.test(tag)) {
        const value = html.slice(token.lastIndex).match(/^[^<]*/)[0].trim().replace(/\s+/g, " ").replace(/"/g, "&quot;");
        tag = tag.replace(/\s*\/?>$/, (end) => ` value="${value}"${end}`);
      }
      if (tag.startsWith("<!--")) { out += tag; continue; }
      // A raw element (textarea, svg, …) keeps its content, but its own attributes are still read by people.
      const open = m[1] ? tag.match(/^<(?:[^>"']|"[^"]*"|'[^']*')*>/)[0] : tag;
      out += cipherAttrs(open) + tag.slice(open.length);
    }
    // Declared after the page's Google Fonts with the same names and weights, so these win.
    // Italics and Shadow Mono only download if something on the page is drawn in them.
    const face = (family, w, italic = false) =>
      `@font-face{font-family:"${family}";src:url(${fontUrl(fontKey(family, w, italic))}) format("truetype");font-weight:${w};${italic ? "font-style:italic;" : ""}font-display:block}`;
    const faces = [...loaded].flatMap(([family, weights]) => [...weights.map((w) => face(family, w)), ...(ITALIC[family] ?? []).map((w) => face(family, w, true))])
      .concat(MONO_WEIGHTS.map((w) => face(MONO, w))).join("");
    // Google Fonts stylesheets whose every family is drawn from these fonts: a render-blocking
    // request for faces the page never uses (and the preconnects for it, once none are left).
    out = out.replace(/<link\b[^>]*href=["']https:\/\/fonts\.googleapis\.com\/css2?\?([^"']*)["'][^>]*>\s*/gi, (tag, query) => {
      const families = [...query.replace(/&amp;/g, "&").matchAll(/(?:^|&)family=([^:&]+)/g)].map((f) => decodeURIComponent(f[1].replace(/\+/g, " ")));
      return families.length && families.every((f) => loaded.has(f)) ? "" : tag;
    });
    if (!/fonts\.googleapis\.com\/css/i.test(out))
      out = out.replace(/<link\b[^>]*rel=["']preconnect["'][^>]*href=["']https:\/\/fonts\.(?:googleapis|gstatic)\.com["'][^>]*>\s*/gi, "");
    // Text is hidden until these load (font-display: block), and the browser would only find them
    // after styling the page: fetch them right away instead.
    const preloads = [...loaded].flatMap(([family, weights]) => weights.map((w) =>
      `<link rel="preload" as="font" type="font/ttf" crossorigin href="${fontUrl(fontKey(family, w))}">`)).join("");
    if (/<head\b[^>]*>/i.test(out)) out = out.replace(/<head\b[^>]*>/i, (tag) => tag + preloads);
    const head = `<style>${faces}${CONTROLS}</style>${SCRIPT}`;
    return /<\/head>/i.test(out) ? out.replace(/<\/head>/i, () => head + "</head>") : head + out;
  };
  return { fonts, encode, encodeText, render };
}
