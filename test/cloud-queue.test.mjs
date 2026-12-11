import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDemandLog, createQueue, peakConcurrent, schedule, summarize } from "../src/server/cloud-queue.mjs";

test("the staged line is always under ten and moves up to the front", () => {
  let t = 1_000_000;
  const q = createQueue({ secret: "k", enabled: true, min: 2, max: 9, stepMs: 5000, workers: 1, now: () => t });
  for (let i = 0; i < 200; i++) {
    const j = q.join("as4452", "c" + i, false);
    assert.ok(j.ahead === (i < 2 ? 0 : Math.min(9, i)), `ahead ${j.ahead} after ${i} others`);
  }
  const j = q.join("as4452", "c1", false);
  assert.equal(j.ahead, 9);
  let last = j.ahead;
  for (let s = 0; s < 120; s++) {
    t += 1000;
    const st = q.status(j.t, "c1");
    assert.ok(st.ahead <= last);
    last = st.ahead;
    if (st.ready) break;
  }
  assert.equal(last, 0);
  assert.ok(q.redeem(j.t, "as4452", "c1"));
});

test("a quiet server has no line: nobody waits for a slot that was never full", () => {
  let t = 0;
  const q = createQueue({ secret: "k", enabled: true, min: 2, max: 9, windowMs: 60_000, workers: 1, now: () => t });
  assert.ok(q.join("as4452", "a", false).ready); // first one in
  assert.ok(q.join("as4452", "a", false).ready); // the same client again isn't a crowd
  assert.ok(q.join("as4452", "b", false).ready); // one other: still no line
  assert.equal(q.join("as4452", "c", false).ahead, 2);
  t += 61_000; // they've all gone quiet
  assert.ok(q.join("as4452", "d", false).ready);
});

test("the crowd counts every cluster worker", () => {
  const q = createQueue({ secret: "k", enabled: true, min: 2, max: 9, workers: 4 });
  q.join("as4452", "a", false);
  assert.equal(q.join("as4452", "b", false).ahead, 4);
});

test("priority and a disabled line start at the front", () => {
  const q = createQueue({ secret: "k", enabled: true, min: 1, max: 9, workers: 1 });
  q.join("as4452", "x", false);
  const p = q.join("as4452", "c", true);
  assert.equal(p.ahead, 0);
  assert.ok(q.redeem(p.t, "as4452", "c"));
  const off = createQueue({ secret: "k", enabled: false, min: 5, max: 9 });
  assert.ok(off.join("as4452", "c", false).ready);
});

test("a ticket can't be used early, by another client, for another game, forged, or after it expires", () => {
  let t = 0;
  const q = createQueue({ secret: "k", enabled: true, min: 3, max: 3, stepMs: 1000, workers: 1, now: () => t });
  for (const o of ["x", "y", "z"]) q.join("as4452", o, false);
  const j = q.join("as4452", "c1", false);
  assert.equal(q.redeem(j.t, "as4452", "c1"), null);
  t += 10_000;
  assert.ok(q.redeem(j.t, "as4452", "c1"));
  assert.equal(q.redeem(j.t, "as4452", "c2"), null);
  assert.equal(q.redeem(j.t, "as0913", "c1"), null);
  const [body] = j.t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), n: 0 })).toString("base64url");
  assert.equal(q.status(forged + "." + j.t.split(".")[1], "c1"), null);
  assert.equal(createQueue({ secret: "other" }).status(j.t, "c1"), null);
  t += 5 * 60_000;
  assert.equal(q.status(j.t, "c1"), null);
});

test("every worker computes the same schedule for a seed", () => {
  assert.deepEqual(schedule(12345, 5, 5000), schedule(12345, 5, 5000));
  const s = schedule(777, 9, 5000);
  for (let i = 1; i < s.length; i++) assert.ok(s[i] - s[i - 1] >= 2500 && s[i] - s[i - 1] <= 7500);
});

test("peak concurrency counts each client once", () => {
  assert.equal(peakConcurrent([
    { c: "a", from: 0, to: 100 },
    { c: "a", from: 50, to: 150 }, // a reconnect
    { c: "b", from: 60, to: 70 },
    { c: "c", from: 200, to: 300 },
  ]).peak, 2);
});

test("the demand log round-trips and sums up per day", async () => {
  const dir = mkdtempSync(join(tmpdir(), "demand-"));
  try {
    const ts = Date.UTC(2026, 11, 10, 18);
    const log = createDemandLog({ dir, now: () => ts });
    log.log("join", { c: "a", g: "as4452", prio: false, ahead: 6 });
    log.log("join", { c: "b", g: "as4452", prio: true, ahead: 0 });
    log.log("join", { c: "c", g: "as0913", prio: false, ahead: 4 });
    log.log("leave", { c: "c", g: "as0913", ahead: 2, waited: 9000 });
    log.log("start", { c: "a", g: "as4452", ok: true, prio: false, waited: 31000 });
    log.log("start", { c: "b", g: "as4452", ok: true, prio: true, waited: 10 });
    log.log("session", { c: "a", from: ts - 600_000 });
    const sum = summarize(await log.read(1), "UTC");
    const [d] = sum.days;
    assert.equal(d.joins, 3);
    assert.equal(d.uniqueClients, 3);
    assert.equal(d.priority, 1);
    assert.equal(d.starts, 2);
    assert.equal(d.gaveUpInLine, 1);
    assert.equal(d.medianWaitSec, 31);
    assert.equal(d.medianSessionMin, 10);
    assert.equal(d.peakConcurrent, 1);
    assert.equal(sum.byHour[18].joins, 3);
    assert.equal(sum.topGames[0].g, "as4452");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
