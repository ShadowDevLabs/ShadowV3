// Entry for public/dist/markdown.js (see scripts/build.mjs): Markdown to HTML that is safe to
// put in innerHTML. marked keeps raw HTML from its input, so a reply can carry <img onerror=…>.
import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common"; // the ~40 everyday languages, not all 190

const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const marked = new Marked({
  gfm: true, // tables, task lists, ~~strikethrough~~, bare links
  renderer: {
    // A fenced block gets a header (its language, and a slot ai.js puts a Copy button in) and
    // highlighting. An unlabelled block is coloured by a guess but labelled just "code": guesses
    // are often the wrong language (Python as Kotlin), which looks fine but would read wrong.
    code({ text, lang }) {
      const name = (lang || "").trim().split(/\s/)[0].toLowerCase();
      let html;
      if (name && hljs.getLanguage(name)) html = hljs.highlight(text, { language: name, ignoreIllegals: true }).value;
      else {
        const guess = text.length < 20_000 ? hljs.highlightAuto(text) : null;
        html = guess && guess.relevance >= 5 ? guess.value : escape(text);
      }
      return `<div class="code-block"><div class="code-head"><span class="code-lang">${escape(name || "code")}</span></div><pre><code class="hljs">${html}</code></pre></div>\n`;
    },
  },
});

// Links open outside the chat, and never with a way back into this page.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.hasAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

// No images (or other things that load by themselves): an answer could otherwise make the browser
// fetch any URL, and text in an uploaded PDF could steer the model into putting the chat in that URL.
export const renderMarkdown = (text) =>
  DOMPurify.sanitize(marked.parse(String(text ?? "")), {
    ADD_ATTR: ["target"],
    FORBID_TAGS: ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "svg", "style", "link", "form"],
    FORBID_ATTR: ["style"], // background: url(...) loads too
  });
