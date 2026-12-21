import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backtest,
  backtestText,
  chooseEstimate,
  modelScorer,
  type Scorer,
} from "../../../src/domain/timing/backtest.ts";
import { finishedIssues } from "../../../src/domain/timing/similar.ts";

const MIN = 60000;
const noise = (n: number) => (((n * 7919) % 101) / 100 - 0.5) * 0.6;

// Minutes grow with complexity, plus noise.
function fixture(count: number) {
  const lines: object[] = [];
  for (let n = 1; n <= count; n++) {
    const complexity = (n % 5) + 1;
    const minutes = Math.exp(1.5 + 0.5 * complexity + noise(n));
    lines.push({
      event: "picked",
      issue: n,
      at: 0,
      issueText: `task${n} word${n % 7} thing\n- [ ] one`,
    });
    lines.push({ event: "stage-start", issue: n, at: 0, provider: "codex" });
    lines.push({ event: "stage-end", issue: n, at: minutes * MIN });
    lines.push({
      event: "scored",
      issue: n,
      at: 0,
      score: {
        similar: [],
        taskType: "feature",
        complexity,
        expectedFiles: 2,
        expectedLines: 50 * complexity,
        openQuestions: 0,
        riskyAreas: [],
      },
    });
    lines.push({ event: "landed", issue: n, at: 1 });
  }
  const path = join(mkdtempSync(join(tmpdir(), "bt-")), "t.jsonl");
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n"));
  return finishedIssues(path);
}

const wild: Scorer = {
  name: "wild",
  estimate: () => ({
    median: 100000,
    band: [50000, 200000],
    basis: "ridge",
    lowConfidence: false,
  }),
};

test("the backtest reports within-2x, coverage and standardised accuracy", async () => {
  const b = await backtest(fixture(40), modelScorer());
  assert.equal(b.scorer, "model");
  assert.ok(b.scored > 25 && b.scored <= 37);
  for (const x of [b.within2x, b.coverage]) assert.ok(x >= 0 && x <= 1);
  assert.ok(b.standardisedAccuracy > 0, `${b.standardisedAccuracy}`);
  assert.match(backtestText(b), /within 2x \d+%, band covers \d+%/);
});

test("a second scorer runs the same backtest unchanged", async () => {
  const b = await backtest(fixture(20), wild);
  assert.equal(b.scorer, "wild");
  assert.equal(b.within2x, 0);
  assert.equal(b.coverage, 0);
  assert.ok(b.standardisedAccuracy < 0);
});

test("the median is the estimate, and the output says so, when the model is worse", async () => {
  const finished = fixture(30);
  const b = await backtest(finished, wild);
  assert.equal(b.beatsMedian, false);
  assert.match(backtestText(b), /no model beats the median/);
  const model = await wild.estimate(finished[0], []);
  const e = chooseEstimate(model, finished, b)!;
  assert.equal(e.basis, "median");
  const sorted = finished.map((f) => f.minutes).sort((a, b) => a - b);
  const mid = (sorted[14] + sorted[15]) / 2;
  assert.ok(Math.abs(e.median - mid) < 1e-9);
});

test("a model that beats the median keeps its estimate", async () => {
  const finished = fixture(40);
  const b = await backtest(finished, modelScorer());
  assert.equal(b.beatsMedian, true);
  const model = {
    median: 5,
    band: [1, 9] as [number, number],
    basis: "ridge" as const,
    lowConfidence: false,
  };
  assert.equal(chooseEstimate(model, finished, b), model);
});

test("with nothing tested or no model estimate, the model's own answer stands", async () => {
  const finished = fixture(4);
  const b = await backtest(finished, modelScorer());
  assert.equal(b.scored, 0);
  assert.doesNotMatch(backtestText(b), /no model beats the median/);
  assert.equal(chooseEstimate(undefined, finished, b), undefined);
  const model = {
    median: 5,
    band: [1, 9] as [number, number],
    basis: "similar" as const,
    lowConfidence: true,
  };
  assert.equal(chooseEstimate(model, finished, b), model);
});
