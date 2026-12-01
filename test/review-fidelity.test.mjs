import assert from "node:assert/strict";
import test from "node:test";
import { selectReview, summarizeReview } from "../scripts/review-fidelity.mjs";

test("the anonymous daily review remains reproducible, capped and mode-stratified", () => {
  const samples = Array.from({ length: 32 }, (_, index) => ({
    id: "a".repeat(16) + index.toString(16), mode: index < 5 ? "serious" : "daily",
    flagged: index % 2 === 0, privateText: "合成正文",
  }));
  const day = "2026-12-01";
  const selected = selectReview({ day, samples });
  assert.equal(selected.samples.length, 20);
  assert.equal(selected.samples.filter(({ mode }) => mode === "serious").length, 5);
  assert.deepEqual(selected, selectReview({ day, samples: samples.toReversed() }));
  assert.doesNotMatch(JSON.stringify(selected), /合成正文/);
  assert.throws(() => selectReview({ day, samples: [samples[0], samples[0]] }));
});

test("the audit report compares rule flags and human judgments using counts only", () => {
  const result = summarizeReview({ day: "2026-12-01", samples: [
    { id: "aaaaaaaaaaaaaaaa", mode: "daily", flagged: true, damaged: false, inCharacter: true },
    { id: "bbbbbbbbbbbbbbbb", mode: "serious", flagged: false, damaged: true, inCharacter: false },
  ] });
  assert.equal(result.reviewed, 2);
  assert.equal(result.modes.daily.falsePositives, 1);
  assert.equal(result.modes.serious.missed, 1);
  assert.doesNotMatch(JSON.stringify(result), /aaaaaaaaaaaaaaaa|bbbbbbbbbbbbbbbb/);
});
