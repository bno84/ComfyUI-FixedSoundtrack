// Run with: node --test tests/*.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  abcTempo, clock, framePlan, parseFileValue, roundHalfEven, snapUnit, snappedEnd,
} from "../web/loop_math.js";

test("the end snaps to whole steps after the start", () => {
  assert.equal(snapUnit("off", 120, 4), null);
  assert.equal(snapUnit("bar", 0, 4), null);
  assert.equal(snapUnit("bar", 120, 4), 2);
  assert.equal(snapUnit("beat", 120, 4), 0.5);
  assert.equal(snappedEnd(12.3, 17.0, 2), 16.3);
  assert.equal(snappedEnd(0, 5.0, 2), 6);       // halves round up
  assert.equal(snappedEnd(0, 0.5, 2), 2);       // at least one step
  assert.equal(snappedEnd(1, 4.2, null), 4.2);
});

test("frames round like Python's round()", () => {
  assert.equal(roundHalfEven(2.5), 2);
  assert.equal(roundHalfEven(3.5), 4);
  assert.equal(roundHalfEven(2.4), 2);
  const plan = framePlan(12.042, 17.583, 20);
  assert.equal(plan.anchor, 289);
  assert.equal(plan.period, 133);
  assert.equal(plan.loopStart, 289 / 24);
  assert.equal(plan.loopEnd, 422 / 24);
  assert.equal(plan.closing, 442 / 24);
});

test("file choices become /view parameters", () => {
  assert.deepEqual(parseFileValue("song.flac"), { filename: "song.flac", subfolder: "", type: "input" });
  assert.deepEqual(parseFileValue("a/b/song.flac [output]"), { filename: "song.flac", subfolder: "a/b", type: "output" });
});

test("clock shows milliseconds", () => {
  assert.equal(clock(75.0423), "1:15.042");
  assert.equal(clock(5), "0:05.000");
});

test("tempo from a score's Q: field, in quarter notes per minute", () => {
  assert.equal(abcTempo("X:1\nM:4/4\nQ:1/4=130\nK:B\nabc|"), 130);
  assert.equal(abcTempo("Q:3/8=60"), 90);
  assert.equal(abcTempo("Q:120"), 120);
  assert.equal(abcTempo("X:1\nK:C\nabc|"), null);
  assert.equal(abcTempo(undefined), null);
});
