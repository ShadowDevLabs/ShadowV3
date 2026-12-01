import test from "node:test";
import assert from "node:assert/strict";
import { fitChats, mergeChats } from "../public/assets/js/sync-merge.js";

const chat = (id, updatedAt, text = "hi") => ({ id, updatedAt, title: id, messages: [{ role: "user", content: text }] });

test("chats from two devices are unioned, newest edit wins", () => {
  const now = Date.now();
  const a = { sessions: [chat("x", now - 10, "old"), chat("y", now - 5)] };
  const b = { sessions: [chat("x", now, "new"), chat("z", now - 1)] };
  const m = mergeChats(a, b);
  assert.deepEqual(m.sessions.map((s) => s.id), ["x", "z", "y"]); // newest first
  assert.equal(m.sessions[0].messages[0].content, "new");
});

test("a deletion beats older copies but not a newer edit", () => {
  const now = Date.now();
  const m = mergeChats({ sessions: [chat("x", now - 100), chat("y", now)] }, { sessions: [], deleted: { x: now - 50, y: now - 50 } });
  assert.deepEqual(m.sessions.map((s) => s.id), ["y"]);
  assert.ok(m.deleted.x);
});

test("old tombstones are dropped", () => {
  const m = mergeChats({ deleted: { gone: Date.now() - 90 * 86_400_000 } }, {});
  assert.deepEqual(m.deleted, {});
});

test("fitChats keeps the newest chats that fit", () => {
  const big = "x".repeat(400);
  const v = { sessions: [chat("a", 3, big), chat("b", 2, big), chat("c", 1, big)], deleted: {} };
  const out = fitChats(v, 1000);
  assert.deepEqual(out.sessions.map((s) => s.id), ["a", "b"]);
  assert.ok(JSON.stringify(out).length <= 1000);
});
