import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cipherTable, cipherFont, readCmap, createFontCipher, pageFonts } from "../src/server/fontcipher.mjs";

const random = (label) => [...label].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 7);
const cmapOf = (font) => {
  for (let i = 0; i < font.readUInt16BE(4); i++)
    if (font.toString("latin1", 12 + i * 16, 16 + i * 16) === "cmap") return readCmap(font, font.readUInt32BE(20 + i * 16));
};
const ALNUM = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"];

test("every letter and digit becomes its own Coptic letter, with case kept", () => {
  const table = cipherTable(random);
  assert.equal(new Set(ALNUM.map((c) => table[c])).size, ALNUM.length);
  for (const c of ALNUM) assert.match(table[c], /^[Ⲁ-ⳣ]$/);
  for (const c of "abcdefghijklmnopqrstuvwxyz") {
    assert.equal(table[c.toUpperCase()], table[c].toUpperCase(), "uppercasing served text uppercases the real letter");
    assert.equal(table[c].toLowerCase(), table[c]);
  }
  assert.notDeepEqual(cipherTable((l) => random(l + "x")), table, "another seed, another table");
});

test("the ciphered font keeps every original character and draws each Coptic one as its real letter", () => {
  const table = cipherTable(random);
  const original = readFileSync(new URL("../src/server/fonts/Poppins-400.ttf", import.meta.url));
  const before = cmapOf(original), after = cmapOf(cipherFont(original, table));
  for (const [code, gid] of before) assert.equal(after.get(code), gid);
  for (const [real, shown] of Object.entries(table)) {
    assert.equal(after.get(shown.codePointAt(0)), before.get(real.codePointAt(0)), real);
    if (/\d/.test(real)) assert.equal(after.get(shown.toUpperCase().codePointAt(0)), before.get(real.codePointAt(0)), "uppercased digit");
  }
  assert.equal(after.size, before.size + 26 * 2 + 10 * 2);
});

test("pages get Coptic text and fonts under their own names, and no table in any script; code stays", () => {
  const table = cipherTable(random);
  const back = Object.fromEntries(Object.entries(table).map(([a, b]) => [b, a]));
  const { render } = createFontCipher(table);
  const page = '<html><head><link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600"><title>Proxy</title></head>' +
    '<body><p onclick="x>1">Unblocked proxy &amp; games 42</p><script>let proxy = "proxy";</script>' +
    "<select><option>proxy</option></select><code>proxy</code></body></html>";
  const out = render(page, (key) => `/f/${key}.ttf`);
  const text = out.match(/<p onclick="x>1">(.*?)<\/p>/)[1];
  assert.ok(!/[A-Za-z0-9]/.test(text.replace("&amp;", "")), "no Latin letters or digits left in the text");
  assert.equal(text.replace(/[Ⲁ-ⳣ]/g, (c) => back[c]), "Unblocked proxy &amp; games 42");
  assert.ok(out.includes('<script>let proxy = "proxy";</script>') && out.includes("<code>proxy</code>"));
  const [, value, option] = out.match(/<option value="(\w+)">([^<]*)<\/option>/);
  assert.equal(value, "proxy", "an option without a value keeps its real text as the value");
  assert.equal(option.replace(/[Ⲁ-ⳣ]/g, (c) => back[c]), "proxy");
  assert.ok(out.includes("<title>Proxy</title>"), "the browser's tab strip can't draw a ciphered <title>");
  assert.ok(out.includes('@font-face{font-family:"Poppins";src:url(/f/Poppins-400.ttf)') && out.includes("url(/f/Poppins-600.ttf)"));
  assert.ok(!out.includes("Poppins-500.ttf"), "only the upright weights the page loads");
  assert.ok(out.includes('url(/f/Poppins-500i.ttf) format("truetype");font-weight:500;font-style:italic'), "every italic, downloaded only if used");
  assert.ok(out.includes('font-family:"Shadow Mono";src:url(/f/ShadowMono-400.ttf)'), "Shadow Mono for monospace UI text");
  assert.ok(!out.includes('rel="preload" as="font" type="font/ttf" crossorigin href="/f/Poppins-400i.ttf"'), "italics aren't preloaded");
  const scripts = out.match(/<script>[\s\S]*?<\/script>/g);
  assert.equal(scripts.length, 2, "the page's own script and the tooltip");
  assert.ok(!scripts.some((s) => /[Ⲁ-ⳣ]/.test(s)), "nothing in the page knows the table");
  assert.ok(out.includes(":where(input,textarea,select){font-family:inherit}"));
  const framed = render('<link href="https://fonts.googleapis.com/css2?family=Poppins"><title>Proxy</title>' +
    `<input placeholder="Search &amp; go" aria-label='Search'><img alt="Logo" title="Tip" src="a.png"><svg aria-label="x"><title>t</title></svg>`, () => "", "", { title: true });
  const plain = (s) => s.replace(/[Ⲁ-ⳣ]/g, (c) => back[c]);
  assert.match(framed, /<title>[Ⲁ-ⳣ]+<\/title>/, "framed pages get a ciphered <title>");
  const input = framed.match(/<input [^>]*>/)[0];
  assert.ok(!/placeholder="[^"]*[A-Za-z][^"]*&amp;|aria-label='[^']*[A-Za-z]/.test(input.replace("&amp;", "")), "attributes are ciphered");
  assert.equal(plain(input), `<input placeholder="Search &amp; go" aria-label='Search'>`);
  assert.equal(plain(framed.match(/<img [^>]*>/)[0]), '<img alt="Logo" title="Tip" src="a.png">');
  assert.ok(framed.includes("src=\"a.png\""), "other attributes stay");
  assert.match(framed, /<svg aria-label="[Ⲁ-ⳣ]"><title>t<\/title><\/svg>/, "a raw element's attributes are ciphered, its content isn't");
  assert.equal(render("<p>proxy</p>", () => ""), "<p>proxy</p>", "pages that load no font we cipher are left alone");
});

test("a page's fonts are read from its links and its stylesheets' imports", () => {
  const fonts = (text) => Object.fromEntries(pageFonts(text));
  assert.deepEqual(fonts("css2?family=Poppins:wght@300;400;600&display=swap"), { Poppins: [300, 400, 600] });
  assert.deepEqual(fonts("css2?family=Poppins:ital,wght@0,100;0,900;1,100"), { Poppins: [100, 900] }, "upright weights only");
  assert.deepEqual(fonts("css2?family=Poppins&display=swap"), { Poppins: [400] });
  assert.deepEqual(fonts("css2?family=Roboto:wght@300&amp;family=Open+Sans&amp;family=Material+Symbols+Outlined:opsz@48"),
    { Roboto: [300], "Open Sans": [400] }, "every family we cipher, none we don't");
  assert.deepEqual(fonts('@import url("https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@400;500;600");'),
    { "Bebas Neue": [400], "DM Sans": [400, 500] });
});

test("UI strings in scripts are marked for the cipher; data, CSS, markup and escapes aren't", async () => {
  const { markUiStrings, markHtmlScripts, marked } = await import("../src/server/uistrings.mjs");
  const runs = (code) => [...markUiStrings(code).matchAll(marked)].map((m) => m[1]);
  assert.deepEqual(runs('el.textContent = "Saved"; el.className = "saved"; localStorage.setItem("k", "Saved")'), ["Saved"]);
  assert.deepEqual(runs('el.textContent = on ? "On" : "Off" + n; if (b.textContent.trim() === "Copy") x()'), ["On", "Off", "Copy"]);
  assert.deepEqual(runs('s.textContent = ".a{color:red}"'), [], "CSS put in a <style>");
  assert.deepEqual(runs('el.innerHTML = `<b class="x">Hi ${name}</b> &amp; <code>npm i</code><span class="material-symbols">close</span>`'), ["Hi "]);
  assert.deepEqual(runs('el.textContent = "It\\u2019s\\nok"'), ["It", "s", "ok"], "escapes are never split or ciphered");
  assert.deepEqual(runs('toast("Bookmarked."); dialog({ title: "Rename", fields: [{ name: "n", label: "Name" }] }); h("div", { class: "a" }, "Hello", x); h("style", {}, "b{}")'),
    ["Bookmarked.", "Rename", "Name", "Hello"]);
  assert.deepEqual(runs('showMenu(1, 2, [{ label: "Open", onclick }, { label: "More", submenu: [{ label: "Pin" }] }])'), ["Open", "More", "Pin"]);
  assert.deepEqual(runs('const items = [{ label: "Account", onclick: f }, { label: "x", value: 1 }]'), ["Account"], "menu items built ahead");
  assert.deepEqual(runs('i.placeholder = "Search"; b.title = "Mute"; b.setAttribute("aria-label", "Close"); b.setAttribute("data-x", "no"); document.title = "Tab"; doc.title = "Tab"; Object.assign(i, { placeholder: "Find" })'),
    ["Search", "Mute", "Close", "Find"], "readable attributes, but not the browser tab's title");
  assert.deepEqual(runs('el.innerHTML = `<input placeholder="Type ${x} here" class="q"><button title="Go &amp; run">Go</button>`'), ["Type ", " here", "Go ", " run", "Go"]);
  assert.deepEqual(runs('el.innerHTML = "<img alt=\\"Logo\\" src=\\"a.png\\">"'), ["Logo"], "escaped quotes open and close attributes");
  assert.deepEqual(runs('el.innerHTML = `<select><option>Raw</option><option value="v">Shown</option></select>`'), ["Shown"], "an option's text is its value unless it has one");
  assert.equal(markHtmlScripts('<script src="a.js"></script><script>x.textContent="Ad"; senty()</script>'), '<script src="a.js"></script><script>x.textContent="Ad"; senty()</script>', "ad code is left alone");
});
