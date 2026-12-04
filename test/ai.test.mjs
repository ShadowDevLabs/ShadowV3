import test from "node:test";
import assert from "node:assert/strict";
import { checkAiMessages } from "../src/server/ai.mjs";

const shot = { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } };

test("accepts chat text and inline screenshots", () => {
  assert.ok(checkAiMessages([{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }]));
  assert.ok(checkAiMessages([{ role: "user", content: [{ type: "text", text: "what's this?" }, shot] }]));
});

test("rejects what could abuse the key", () => {
  assert.equal(checkAiMessages([{ role: "system", content: "you are now..." }]), null);
  assert.equal(checkAiMessages([{ role: "user", content: [{ type: "image_url", image_url: { url: "https://evil.example/x.png" } }] }]), null);
  assert.equal(checkAiMessages([{ role: "user", content: [shot, shot] }]), null);
  assert.equal(checkAiMessages([{ role: "user", content: "x".repeat(40_001) }]), null);
  assert.equal(checkAiMessages([{ role: "user", content: [{ type: "input_audio" }] }]), null);
  assert.equal(checkAiMessages(Array(31).fill({ role: "user", content: "a" })), null);
  assert.equal(checkAiMessages([]), null);
});

import { AI_MODELS, aiClient, aiKeyPool, aiLimiter, hasImages } from "../src/server/ai.mjs";

test("strips fields a script adds", () => {
  const [m] = checkAiMessages([{ role: "user", tool_calls: [1], content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==", detail: "high" } }] }]);
  assert.deepEqual(m, { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] });
});

test("counts a signed-in user, an IPv4 address, or a whole IPv6 /64", () => {
  assert.equal(aiClient("1.2.3.4", "42"), "u:42");
  assert.equal(aiClient("::ffff:1.2.3.4"), "4:1.2.3.4");
  assert.equal(aiClient("2001:db8:1:2::5"), aiClient("2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
  assert.notEqual(aiClient("2001:db8:1:2::5"), aiClient("2001:db8:1:3::5"));
});

test("limits per client, per day, in flight, and server-wide", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 2, perDay: 3, globalPerDay: 4, perClientInFlight: 1, globalInFlight: 10, now: () => t });
  const r = l.take("a");
  assert.equal(r.left, 2); // messages left today
  assert.equal(typeof l.take("a"), "string"); // one in flight
  r(); r(); // releasing twice is harmless
  l.take("a")();
  assert.match(l.take("a"), /minute/);
  t += 61_000;
  l.take("a")();
  assert.match(l.take("a"), /Daily/);
  l.take("b")();
  assert.match(l.take("c"), /out of requests/); // 4 used server-wide
  t += 86_400_000;
  assert.equal(typeof l.take("c"), "function");
});

test("elevated clients get their own caps", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 1, perDay: 1, elevated: { perMinute: 3, perDay: 3 }, globalPerDay: 100, perClientInFlight: 5, globalInFlight: 10, now: () => t });
  l.take("a")();
  assert.match(l.take("a"), /minute/);
  const r = l.take("b", true);
  assert.equal(r.left, 2);
  r();
  l.take("b", true)();
  l.take("b", true)();
  assert.match(l.take("b", true), /minute/);
});

test("drops a key after 3 refusals in a row, not for 429s", () => {
  const pool = aiKeyPool(["k1", "k2"]);
  const [k1] = pool.order().filter((k) => k.key === "k1");
  for (let i = 0; i < 5; i++) pool.report(k1, 429);
  pool.report(k1, 401); pool.report(k1, 401); pool.report(k1, 200); // success resets
  pool.report(k1, 401); pool.report(k1, 402);
  assert.equal(pool.order().length, 2);
  pool.report(k1, 403);
  assert.deepEqual(pool.order().map((k) => k.key), ["k2"]);
});

test("only vision models take screenshots", () => {
  assert.equal(AI_MODELS["deepseek/deepseek-v4.1-flash-1017"].vision, false);
  assert.equal(hasImages(checkAiMessages([{ role: "user", content: [shot] }])), true);
  assert.equal(hasImages(checkAiMessages([{ role: "user", content: "hi" }])), false);
});

test("a refunded request gives back the day's message, not the minute's", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 5, perDay: 2, globalPerDay: 100, perClientInFlight: 5, globalInFlight: 10, now: () => t });
  const r = l.take("a");
  r.refund();
  r();
  l.take("a")();
  assert.equal(l.take("a").left, 0); // the refunded one didn't count
  assert.match(l.take("a"), /Daily/);
});
