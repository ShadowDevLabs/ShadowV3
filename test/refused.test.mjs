import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// The page's two pure rules, without the browser modules around them.
const source = readFileSync(new URL("../public/assets/js/refused.js", import.meta.url), "utf8").replace(/^import .*$/gm, "");
const { isRefusal, knownSite } = await import("data:text/javascript," + encodeURIComponent(source));

test("refusals are told from ordinary pages", () => {
  for (const [title, text, status] of [
    ["Reddit - Blocked", "You've been blocked by network security. To continue, log in to your Reddit account.", 403],
    ["Access Denied", "You don't have permission to access this server. Reference #18.2f", 403],
    ["Attention Required! | Cloudflare", "Sorry, you have been blocked. You are unable to access example.com", 403],
    ["", "Our systems have detected unusual traffic from your computer network.", 429],
    ["Pardon Our Interruption", "As you were browsing something about your browser made us think you were a bot.", 200],
    ["Netflix", "You seem to be using an unblocker or proxy. Please turn off any of these services and try again.", 200],
    ["", "Let's confirm you are human", 202],
    ["", "Please verify you are a human", 403],
    ["Access denied", "Error 1020", 403],
    ["", "", 429],
  ]) assert.equal(isRefusal({ title, text, status }), true, title + " / " + text);
  for (const [title, text, status] of [
    ["403 Forbidden", "nginx", 403],
    ["Private repository", "You need to sign in to see this page.", 403],
    ["Page not found", "We couldn't find that page.", 404],
    ["Example Domain", "This domain is for use in illustrative examples in documents.", 200],
    ["Sign in", "Email or username. Password. Forgot your password?", 200],
    ["Unblocked games", "Play the best games at school. No downloads.", 200],
    ["Why was my IP blocked?", "Your IP address was blocked. ".repeat(200), 200],
  ]) assert.equal(isRefusal({ title, text, status }), false, title + " / " + text.slice(0, 60));
});

test("listed sites match with their subdomains, and nothing that only looks like them", () => {
  const sites = { "instagram.com": "Instagram" };
  assert.equal(knownSite(sites, "www.instagram.com"), "Instagram");
  assert.equal(knownSite(sites, "instagram.com"), "Instagram");
  for (const host of ["notinstagram.com", "instagram.com.evil.example", "localhost", "constructor"]) assert.equal(knownSite(sites, host), undefined, host);
});
