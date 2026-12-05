import test from "node:test";
import assert from "node:assert/strict";
import { fingerprints, mergeSection, planSync } from "../public/assets/js/sync-sitedata.js";

const all = { cookies: true, local: true, session: true, files: true };

test("first sync unions both sides, this device winning where both have an item", () => {
  assert.deepEqual(mergeSection({}, { a: "mine", b: "only here" }, { a: "theirs", c: "only there" }), { a: "mine", b: "only here", c: "only there" });
});

test("edits and deletions travel in both directions", () => {
  const synced = { a: "1", b: "2", c: "3" };
  const base = fingerprints(synced);
  // Here: changed a, deleted b. There: changed c, added d.
  const local = { a: "1 edited", c: "3" };
  const remote = { a: "1", b: "2", c: "3 edited", d: "4" };
  assert.deepEqual(mergeSection(base, local, remote), { a: "1 edited", c: "3 edited", d: "4" });
  // Deleted there, untouched here: gone here too.
  assert.deepEqual(mergeSection(base, synced, { a: "1", c: "3" }), { a: "1", c: "3" });
});

test("a switched-off section keeps the server's copy and is never applied here", () => {
  const remote = { cookies: { x: { name: "sid", value: "1" } }, local: { "https://a.com@k": "v" } };
  const plan = planSync({ base: { cookies: { x: "old" } }, local: { local: { "https://a.com@k": "v" } }, remote, enabled: { ...all, cookies: false } });
  assert.deepEqual(plan.record.cookies, remote.cookies);
  assert.deepEqual(plan.base.cookies, { x: "old" });
  assert.ok(!plan.applyHere.includes("cookies"));
});

test("plan pushes only when this device has something the server lacks", () => {
  const remote = { local: { "https://a.com@k": "v" } };
  const same = planSync({ base: { local: fingerprints(remote.local) }, local: { local: { ...remote.local } }, remote, enabled: { ...all, cookies: false, session: false, files: false } });
  assert.equal(same.push, false);
  assert.deepEqual(same.applyHere, []);
  const newer = planSync({ base: { local: fingerprints(remote.local) }, local: { local: { "https://a.com@k": "v2" } }, remote, enabled: { ...all, cookies: false, session: false, files: false } });
  assert.equal(newer.push, true);
  assert.equal(newer.record.local["https://a.com@k"], "v2");
});

test("an item left out here (too big to sync) isn't deleted elsewhere", () => {
  // Never synced from here, so its absence is not a change: the server's copy stays.
  assert.deepEqual(mergeSection({}, {}, { big: "x" }), { big: "x" });
});

test("unchangedSince: only an exact match with what was last synced counts as unchanged", async () => {
  const { unchangedSince } = await import("../public/assets/js/sync-sitedata.js");
  const local = { local: { "https://a.com@k": "v" } };
  const base = { local: fingerprints(local.local) };
  assert.equal(unchangedSince(base, local), true);
  assert.equal(unchangedSince(base, { local: { "https://a.com@k": "v2" } }), false);
  assert.equal(unchangedSince(base, { local: {} }), false, "a deletion is a change");
  assert.equal(unchangedSince(base, { ...local, cookies: { x: 1 } }), false, "a newly enabled section with data");
});
