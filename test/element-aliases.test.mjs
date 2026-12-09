import test from "node:test";
import assert from "node:assert/strict";
import { ALIASED_TAGS, ElementAliases, rewriteSelector, rewriteCss } from "../src/client/element-aliases.js";

const aliases = new ElementAliases("unit-test-seed");

test("aliases are deterministic, distinct, valid custom-element names", () => {
  const same = new ElementAliases("unit-test-seed");
  const other = new ElementAliases("another-seed");
  const values = Object.values(aliases.forward);
  assert.equal(values.length, ALIASED_TAGS.length);
  assert.equal(new Set(values).size, values.length);
  for (const tag of ALIASED_TAGS) {
    assert.match(aliases.forward[tag], /^x-[0-9a-f]{8}-[a-z]$/);
    assert.equal(same.forward[tag], aliases.forward[tag]);
    assert.notEqual(other.forward[tag], aliases.forward[tag]);
    assert.equal(aliases.unalias(aliases.forward[tag]), tag);
  }
  assert.equal(aliases.unalias(aliases.forward["yt-icon"].toUpperCase()), "YT-ICON");
});

test("parsed HTML nodes and inline style selectors use the same aliases", () => {
  // Scramjet's NullArray has no prototype and therefore no Symbol.iterator.
  const nullArray = (items) => Object.setPrototypeOf(items, null);
  const root = {
    children: nullArray([{
      name: "yt-icon",
      attribs: { "data-tag": "yt-icon" },
      children: [{ type: "text", data: "yt-icon stays literal text" }],
    }, {
      name: "style",
      children: nullArray([{ type: "text", data: 'ytd-searchbox { color: red; content: "yt-icon" }' }]),
    }]),
  };
  aliases.rewriteRoot({ root });
  const icon = root.children[0];
  assert.equal(icon.name, aliases.forward["yt-icon"]);
  assert.equal(icon.attribs["data-tag"], "yt-icon");
  assert.equal(icon.children[0].data, "yt-icon stays literal text");
  assert.match(root.children[1].children[0].data, new RegExp(`^${aliases.forward["ytd-searchbox"]}`));
  assert.match(root.children[1].children[0].data, /content: "yt-icon"/);
});

test("selector rewriting covers type positions without changing classes, IDs or attribute values", () => {
  const cases = new Map([
    ["yt-icon", aliases.forward["yt-icon"]],
    ["div yt-icon", `div ${aliases.forward["yt-icon"]}`],
    ['yt-icon[data-name="yt-icon"]', `${aliases.forward["yt-icon"]}[data-name="yt-icon"]`],
    ["div > ytd-searchbox + yt-icon ~ ytd-miniplayer", `div > ${aliases.forward["ytd-searchbox"]} + ${aliases.forward["yt-icon"]} ~ ${aliases.forward["ytd-miniplayer"]}`],
    ["div:not(yt-icon, .other)", `div:not(${aliases.forward["yt-icon"]}, .other)`],
    ["ytd-miniplayer::before", `${aliases.forward["ytd-miniplayer"]}::before`],
    ["yt-icon|widget", "yt-icon|widget"],
    ["*|yt-icon", `*|${aliases.forward["yt-icon"]}`],
  ]);
  for (const [input, expected] of cases) assert.equal(rewriteSelector(input, aliases.forward), expected, input);
  for (const input of [".yt-icon", "#yt-icon", '[data-tag="ytd-searchbox"]', ".thing > #yt-icon"]) {
    assert.equal(rewriteSelector(input, aliases.forward), input, input);
  }
});

test("CSS rewriting handles nested rules but leaves declarations and URLs alone", () => {
  const input = `yt-icon { content: "yt-icon"; background: url("/yt-icon.png") }
@media (min-width: 0px) { ytd-searchbox { color: red } }
@keyframes yt-icon { from { opacity: 0 } to { opacity: 1 } }`;
  const output = rewriteCss(input, aliases.forward);
  assert.match(output, new RegExp(`^${aliases.forward["yt-icon"]} \\{`));
  assert.match(output, new RegExp(`@media[\\s\\S]*${aliases.forward["ytd-searchbox"]} \\{`));
  assert.match(output, /content: "yt-icon"/);
  assert.match(output, /url\("\/yt-icon.png"\)/);
  assert.match(output, /@keyframes yt-icon/);
});

test("HTML serialization restores page-facing original tag names", () => {
  const icon = aliases.forward["yt-icon"];
  const search = aliases.forward["ytd-searchbox"];
  const html = `<${icon} data-tag="yt-icon"><${search}></${search}></${icon}>`;
  assert.equal(aliases.restoreHtml(html), '<yt-icon data-tag="yt-icon"><ytd-searchbox></ytd-searchbox></yt-icon>');
  assert.equal(aliases.restoreHtml('<p data-tag="yt-icon">yt-icon</p>'), '<p data-tag="yt-icon">yt-icon</p>');
});
