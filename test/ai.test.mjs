import test from "node:test";
import assert from "node:assert/strict";
import { checkAiMessages } from "../src/server/ai.mjs";

const shot = { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" } };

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

import { AI_MODELS, aiClient, aiKeyPool, aiLimiter, hasFiles, hasImages } from "../src/server/ai.mjs";

test("strips fields a script adds", () => {
  const [m] = checkAiMessages([{ role: "user", tool_calls: [1], content: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgoAAAAN", detail: "high" } }] }]);
  assert.deepEqual(m, { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgoAAAAN" } }] });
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
  assert.match(l.take("a"), /today's AI messages/);
  l.take("b")();
  assert.match(l.take("c"), /out of requests/); // 4 used server-wide
  t += 86_400_000;
  assert.equal(typeof l.take("c"), "function");
});

test("a named tier gets its own caps", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 1, perDay: 1, tiers: { plus: { perMinute: 3, perDay: 3 } }, globalPerDay: 100, perClientInFlight: 5, globalInFlight: 10, now: () => t });
  l.take("a")();
  assert.match(l.take("a"), /minute/);
  const r = l.take("b", "plus");
  assert.equal(r.left, 2);
  r();
  l.take("b", "plus")();
  l.take("b", "plus")();
  assert.match(l.take("b", "plus"), /minute/);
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
  assert.equal(AI_MODELS["zhipu/glm-5.4"].vision, false);
  assert.equal(hasImages(checkAiMessages([{ role: "user", content: [shot] }])), true);
  assert.equal(hasImages(checkAiMessages([{ role: "user", content: "hi" }])), false);
});

test("the free models stay free and the paid ones are Pro", () => {
  const free = Object.keys(AI_MODELS).filter((m) => !AI_MODELS[m].tier);
  assert.deepEqual(free.sort(), ["anthropic/claude-haiku-5.5", "deepseek/deepseek-v4.1-flash-1017", "qwen/qwen4-35b-a3b", "zhipu/glm-5.3-flash"]);
  assert.equal(AI_MODELS["openai/gpt-6.2-sol"].tier, "premium");
  assert.equal(AI_MODELS["x-ai/grok-4.3"].tier, "booster");
});

test("a refunded request gives back the day's message, not the minute's", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 5, perDay: 2, globalPerDay: 100, perClientInFlight: 5, globalInFlight: 10, now: () => t });
  const r = l.take("a");
  r.refund();
  r();
  l.take("a")();
  assert.equal(l.take("a").left, 0); // the refunded one didn't count
  assert.match(l.take("a"), /today's AI messages/);
});

test("uploads (PDFs, extra images, long text) are Shadow AI Pro only", () => {
  const pdf = { type: "file", file: { filename: "notes.pdf", file_data: "data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iaiA8PCA+PiBlbmRvYmoKJSVFT0Y=" } };
  const upload = [{ role: "user", content: [{ type: "text", text: "summarise" }, pdf, shot, shot] }];
  assert.equal(checkAiMessages(upload), null);
  assert.ok(hasFiles(checkAiMessages(upload, true)));
  assert.equal(checkAiMessages([{ role: "user", content: "x".repeat(100_000) }]), null);
  assert.ok(checkAiMessages([{ role: "user", content: "x".repeat(100_000) }], true));
  // Still inline PDFs only, from the user, within the caps.
  const bad = (part) => checkAiMessages([{ role: "user", content: [part] }], true);
  assert.equal(bad({ type: "file", file: { filename: "x.pdf", file_data: "https://evil.example/x.pdf" } }), null);
  assert.equal(bad({ type: "file", file: { filename: "x.exe", file_data: "data:application/x-msdownload;base64,AAAA" } }), null);
  assert.equal(checkAiMessages([{ role: "assistant", content: [pdf] }], true), null);
  assert.equal(checkAiMessages([{ role: "user", content: [pdf, pdf, pdf, pdf, pdf] }], true), null);
  assert.equal(checkAiMessages([{ role: "user", content: [shot, shot, shot, shot, shot, shot] }], true), null);
  assert.equal(AI_MODELS["zhipu/glm-5.3-flash"].files, false);
});

test("Pro has a daily token budget as well as a message cap", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 99, perDay: 10, tiers: { plus: { perMinute: 99, perDay: 100, tokensPerDay: 1000 } }, globalPerDay: 999, perClientInFlight: 5, globalInFlight: 10, now: () => t });
  const r = l.take("p", "plus");
  assert.equal(r.tokensLeft, 1000);
  r.spend(600);
  r();
  t += 1000;
  const r2 = l.take("p", "plus");
  assert.equal(r2.tokensLeft, 400);
  r2.spend(500);
  r2();
  // Over the budget with 98 messages still left: wait for the reset.
  assert.match(l.take("p", "plus"), /today's AI allowance\. It resets in 24h 0m/);
  assert.equal(l.take("f").tokensLeft, undefined); // free: messages only
  t = 86_400_000;
  assert.equal(l.take("p", "plus").tokensLeft, 1000);
});

test("usage reports today's counts without using anything", () => {
  let t = 0;
  const l = aiLimiter({ perMinute: 99, perDay: 10, tiers: { plus: { perMinute: 99, perDay: 100, tokensPerDay: 1000 } }, globalPerDay: 999, perClientInFlight: 5, globalInFlight: 10, now: () => t });
  assert.deepEqual(l.usage("a"), { messages: 0, perDay: 10, tokens: 0, tokensPerDay: null, resetsIn: null });
  const r = l.take("p", "plus");
  r.spend(250);
  r();
  t = 1000;
  assert.deepEqual(l.usage("p", "plus"), { messages: 1, perDay: 100, tokens: 250, tokensPerDay: 1000, resetsIn: 86_399_000 });
  assert.equal(l.usage("p", "plus").messages, 1); // peeking twice changes nothing
  t = 86_400_000;
  assert.equal(l.usage("p", "plus").messages, 0);
});

test("uploads must really be what they claim, small enough, and inert", () => {
  const b64 = (s) => Buffer.from(s, "latin1").toString("base64");
  const pdfPart = (body, filename = "a.pdf") => ({ type: "file", file: { filename, file_data: "data:application/pdf;base64," + b64(body) } });
  const one = (part) => checkAiMessages([{ role: "user", content: [part] }], true);
  // An .exe (starts "MZ") or a script relabelled as a PDF or an image.
  assert.equal(one(pdfPart("MZ\x90\x00 this is not a pdf")), null);
  assert.equal(one({ type: "image_url", image_url: { url: "data:image/png;base64," + b64("<script>alert(1)</script>") } }), null);
  // PDFs that run things or carry attached files.
  assert.equal(one(pdfPart("%PDF-1.7\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj")), null);
  assert.equal(one(pdfPart("%PDF-1.7\n1 0 obj << /Type /EmbeddedFile >> endobj")), null);
  assert.equal(one(pdfPart("%PDF-1.7\n1 0 obj << /S /Launch /F (cmd.exe) >> endobj")), null);
  // Too big (over 4 MB once decoded).
  assert.equal(one(pdfPart("%PDF-1.7\n" + "x".repeat(4 * 1024 * 1024))), null);
  // A plain PDF passes, with its name cleaned of folders and odd characters.
  const ok = one(pdfPart("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj", "..\\..\\evil<script>.pdf"));
  assert.equal(ok[0].content[0].file.filename, "evil_script_.pdf");
});
