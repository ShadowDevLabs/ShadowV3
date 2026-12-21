// The site a relay host shows everyone who isn't opening its Wisp tunnel: a small, complete blog
// (home, posts, archive, about, feed, sitemap, favicon, 404), built from a seed so the same host
// always shows the same site and different hosts show different ones. Unrelated to the shell decoy
// in shadow-ops. Content: relay-decoy-content.mjs.
import { createHash } from "node:crypto";
import { FIRST_NAMES, LAST_INITIALS, THEMES } from "./relay-decoy-content.mjs";

/** Deterministic random numbers from a seed (sha256 in counter mode). */
const rng = (seed) => {
  let counter = 0;
  let pool = [];
  return () => {
    if (!pool.length) {
      const h = createHash("sha256").update(seed).update(String(counter++)).digest();
      for (let i = 0; i < 32; i += 4) pool.push(h.readUInt32BE(i) / 2 ** 32);
    }
    return pool.shift();
  };
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const PALETTES = [
  { bg: "#fbfaf7", fg: "#262420", muted: "#6b665d", accent: "#9a5b2e", line: "#e7e2d9" },
  { bg: "#ffffff", fg: "#1f2328", muted: "#636c76", accent: "#1f6f50", line: "#e5e7ea" },
  { bg: "#f7f8fb", fg: "#20242e", muted: "#5d6472", accent: "#3b5bdb", line: "#e1e4ec" },
  { bg: "#fffdf8", fg: "#2d2a26", muted: "#73695e", accent: "#b23a48", line: "#ece5da" },
  { bg: "#f6f7f4", fg: "#23271f", muted: "#626a5a", accent: "#4d7c0f", line: "#e0e4da" },
  { bg: "#111418", fg: "#e6e8eb", muted: "#9aa3ad", accent: "#e8a33d", line: "#262b31" },
];
const FONTS = [
  { body: "Georgia,Cambria,'Times New Roman',serif", head: "Georgia,Cambria,serif" },
  { body: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif", head: "system-ui,-apple-system,'Segoe UI',sans-serif" },
  { body: "'Iowan Old Style','Palatino Linotype',Palatino,serif", head: "system-ui,-apple-system,sans-serif" },
  { body: "Charter,'Bitstream Charter','Sitka Text',Cambria,serif", head: "Charter,Cambria,serif" },
];
const MONTHS = "January February March April May June July August September October November December".split(" ");
const DAY = 86400000;

/**
 * Builds the site for one host. `now` is a date the posts are dated back from (fixed per seed
 * generation so a site doesn't shift around between requests). Returns { pages: Map(path → page) },
 * page = { type, body }, plus notFound.
 */
export const buildDecoy = (host, seed, now = Date.now()) => {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const themeKey = pick(Object.keys(THEMES));
  const theme = THEMES[themeKey];
  const [n1, n2] = pick(theme.names);
  const siteName = `${n1} ${n2}`;
  const tagline = pick(theme.tagline);
  const author = `${pick(FIRST_NAMES)} ${pick(LAST_INITIALS)}.`;
  const palette = pick(PALETTES);
  const font = pick(FONTS);
  const layout = r() < 0.5 ? "bar" : "stack";

  // 4 to all posts, shuffled, dated back from `now` a week to two months apart.
  const shuffled = [...theme.posts].map((p) => [r(), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  const count = Math.min(shuffled.length, 4 + Math.floor(r() * (shuffled.length - 3)));
  let at = now - (2 + Math.floor(r() * 20)) * DAY;
  const posts = shuffled.slice(0, count).map((p) => {
    const date = new Date(at);
    at -= (7 + Math.floor(r() * 55)) * DAY;
    return { ...p, date, minutes: Math.max(2, Math.round(p.body.join(" ").split(/\s+/).length / 200)) };
  });
  const founded = new Date(at - 30 * DAY).getUTCFullYear();
  const fmt = (d) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  const iso = (d) => d.toISOString().slice(0, 10);
  const base = `https://${host}`;

  const css = `
:root{color-scheme:${palette.bg === "#111418" ? "dark" : "light"}}
*{box-sizing:border-box}
html{background:${palette.bg};color:${palette.fg};font:17px/1.65 ${font.body};-webkit-text-size-adjust:100%}
body{margin:0}
a{color:${palette.accent};text-decoration-thickness:1px;text-underline-offset:2px}
.wrap{max-width:42rem;margin:0 auto;padding:0 1.25rem}
header.site{border-bottom:1px solid ${palette.line};padding:${layout === "bar" ? "1rem 0" : "2.5rem 0 1.5rem"};margin-bottom:2.5rem}
header.site .wrap{display:flex;${layout === "bar" ? "align-items:center;justify-content:space-between" : "flex-direction:column;gap:.4rem"}}
.brand{font:700 1.2rem/1.2 ${font.head};color:${palette.fg};text-decoration:none}
.tag{color:${palette.muted};font-size:.95rem;margin:0}
nav a{font:500 .92rem ${font.head};color:${palette.muted};text-decoration:none;margin-${layout === "bar" ? "left" : "right"}:1.1rem}
nav a:hover{color:${palette.accent}}
h1,h2,h3{font-family:${font.head};line-height:1.25;letter-spacing:-.01em}
h1{font-size:1.9rem;margin:.2rem 0 .6rem}
h2{font-size:1.3rem;margin:0 0 .3rem}
.meta{color:${palette.muted};font-size:.88rem}
.post-list{list-style:none;padding:0;margin:0}
.post-list li{padding:1.1rem 0;border-bottom:1px solid ${palette.line}}
.post-list h2 a{color:${palette.fg};text-decoration:none}
.post-list h2 a:hover{color:${palette.accent}}
.post-list p{margin:.35rem 0 0;color:${palette.muted}}
article p{margin:0 0 1.15rem}
footer.site{border-top:1px solid ${palette.line};margin-top:3.5rem;padding:1.5rem 0 3rem;color:${palette.muted};font-size:.85rem}
footer.site .wrap{display:flex;justify-content:space-between;flex-wrap:wrap;gap:.5rem}
footer.site a{color:${palette.muted}}`;

  const shell = (title, main, description = tagline) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="author" content="${esc(author)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" type="application/rss+xml" title="${esc(siteName)}" href="/feed.xml">
<style>${css}</style>
</head>
<body>
<header class="site"><div class="wrap">
<div><a class="brand" href="/">${esc(siteName)}</a>${layout === "stack" ? `<p class="tag">${esc(tagline)}</p>` : ""}</div>
<nav><a href="/">Home</a><a href="/archive/">Archive</a><a href="/about/">About</a></nav>
</div></header>
<main class="wrap">
${main}
</main>
<footer class="site"><div class="wrap">
<span>&copy; ${founded === new Date(now).getUTCFullYear() ? founded : `${founded}–${new Date(now).getUTCFullYear()}`} ${esc(author)}</span>
<span><a href="/feed.xml">RSS</a></span>
</div></footer>
</body>
</html>
`;

  const excerpt = (p) => {
    const first = p.body[0];
    const cut = first.indexOf(". ", 80);
    return cut > 0 ? first.slice(0, cut + 1) : first;
  };
  const list = (items) =>
    `<ul class="post-list">\n${items
      .map((p) => `<li><h2><a href="/posts/${p.slug}/">${esc(p.title)}</a></h2><div class="meta"><time datetime="${iso(p.date)}">${fmt(p.date)}</time> · ${p.minutes} min read</div><p>${esc(excerpt(p))}</p></li>`)
      .join("\n")}\n</ul>`;

  const pages = new Map();
  const html = (path, body) => pages.set(path, { type: "text/html; charset=utf-8", body });

  html("/", shell(siteName, `${layout === "bar" ? `<p class="tag">${esc(tagline)}</p>\n` : ""}${list(posts.slice(0, 5))}`));
  html("/archive/", shell(`Archive · ${siteName}`, `<h1>Archive</h1>\n${list(posts)}`));
  html(
    "/about/",
    shell(`About · ${siteName}`, `<h1>About</h1>\n${theme.about.map((t) => `<p>${esc(t)}</p>`).join("\n")}\n<p>— ${esc(author)}</p>`, `About ${siteName}`),
  );
  for (const p of posts)
    html(
      `/posts/${p.slug}/`,
      shell(
        `${p.title} · ${siteName}`,
        `<article>\n<h1>${esc(p.title)}</h1>\n<div class="meta"><time datetime="${iso(p.date)}">${fmt(p.date)}</time> · ${esc(author)}</div>\n<br>\n${p.body.map((t) => `<p>${esc(t)}</p>`).join("\n")}\n</article>`,
        excerpt(p),
      ),
    );

  pages.set("/feed.xml", {
    type: "application/rss+xml; charset=utf-8",
    body: `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>${esc(siteName)}</title><link>${base}/</link><description>${esc(tagline)}</description><language>en</language>
${posts.map((p) => `<item><title>${esc(p.title)}</title><link>${base}/posts/${p.slug}/</link><guid>${base}/posts/${p.slug}/</guid><pubDate>${p.date.toUTCString()}</pubDate><description>${esc(excerpt(p))}</description></item>`).join("\n")}
</channel></rss>
`,
  });
  pages.set("/sitemap.xml", {
    type: "application/xml; charset=utf-8",
    body: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${["/", "/archive/", "/about/", ...posts.map((p) => `/posts/${p.slug}/`)].map((u) => `<url><loc>${base}${u}</loc></url>`).join("\n")}
</urlset>
`,
  });
  pages.set("/robots.txt", { type: "text/plain; charset=utf-8", body: `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n` });
  pages.set("/favicon.svg", {
    type: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="${pick([8, 14, 32])}" fill="${palette.accent}"/><text x="32" y="44" font-family="Georgia,serif" font-size="36" font-weight="700" text-anchor="middle" fill="#fff">${esc(n1[0])}</text></svg>`,
  });

  const notFound = { type: "text/html; charset=utf-8", body: shell(`Page not found · ${siteName}`, `<h1>Page not found</h1>\n<p>That page doesn't exist, or it moved. Try the <a href="/archive/">archive</a>.</p>`) };
  return { pages, notFound, theme: themeKey, siteName };
};
