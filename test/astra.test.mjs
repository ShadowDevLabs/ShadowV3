import test from "node:test";
import assert from "node:assert/strict";
import { ASTRA_ROUTES, catalogFrom, mapLocation, scopeCookie, upstreamCookies, withAstraPrefix } from "../src/server/astra.mjs";

test("Astra's cookies are renamed and scoped to the base path, host-only", () => {
  assert.equal(
    scopeCookie("coursework_uid=abc; Max-Age=15552000; Path=/; Domain=astra-education.top; HttpOnly; Secure; SameSite=Lax", "/kfqzpa"),
    "a.coursework_uid=abc; Path=/kfqzpa/; Max-Age=15552000; HttpOnly; Secure; SameSite=Lax",
  );
  assert.equal(scopeCookie("garbage", "/x"), null);
});

test("only Astra's own cookies go upstream: Shadow's session cookies never do", () => {
  assert.equal(upstreamCookies("__Host-shadow-member=secret; a.coursework_uid=abc; theme=dark; a.x=1"), "coursework_uid=abc; x=1");
  assert.equal(upstreamCookies("__Host-shadow-member=secret"), undefined);
  assert.equal(upstreamCookies("a.=empty"), undefined);
  assert.equal(upstreamCookies(undefined), undefined);
});

test("redirects to Astra stay under the base path; other hosts are left alone", () => {
  const up = new URL("https://astra-education.top");
  assert.equal(mapLocation("https://astra-education.top/sdk/?a=1", "/kfqzpa", up), "/kfqzpa/sdk/?a=1");
  assert.equal(mapLocation("/embed/sdk/as4452", "/kfqzpa", up), "/kfqzpa/embed/sdk/as4452");
  assert.equal(mapLocation("https://discord.gg/x", "/kfqzpa", up), "https://discord.gg/x");
});

test("catalog keeps every provider, drops bad entries, keeps logos as local paths", () => {
  const games = catalogFrom({
    games: [
      { embedId: "as4452", gameName: "Tomb Raider", logo: "/cg/tomb-raider-grid.jpg", provider: "primary" },
      { embedId: "as0913", gameName: "Roblox", logo: "/cg/tg-roblox-grid.jpg", provider: "quaternary" },
      { embedId: "as5575", gameName: "Clash Royale", logo: "/cg/x.jpg", provider: "tertiary" },
      { embedId: "as9053", gameName: "Grand Theft Auto V", logo: "//evil.example/x.jpg", provider: "secondary" },
      { embedId: "<script>", gameName: "x", provider: "primary" },
    ],
  });
  assert.deepEqual(games, [
    { id: "as4452", n: "Tomb Raider", i: "/cg/tomb-raider-grid.jpg" },
    { id: "as0913", n: "Roblox", i: "/cg/tg-roblox-grid.jpg" },
    { id: "as5575", n: "Clash Royale", i: "/cg/x.jpg" },
    { id: "as9053", n: "Grand Theft Auto V", i: "" },
  ]);
  assert.deepEqual(catalogFrom(null), []);
});

test("the seeded path never lands on one of Astra's own route names", () => {
  for (const name of ["embed", "sdk", "games", "chrome"]) assert.ok(ASTRA_ROUTES.has(name));
});

test("Astra's pages get window.__ASTRA_PREFIX__ before their scripts, so lazy chunks load under the path", () => {
  const html = withAstraPrefix('<!doctype html><html><head lang="en"><script type="module" src="/kfqzpa/assets/index.js"></script></head></html>', "/kfqzpa");
  assert.match(html, /^<!doctype html><html><head lang="en"><script>window\.__ASTRA_PREFIX__="\/kfqzpa"<\/script><script type="module"/);
});
