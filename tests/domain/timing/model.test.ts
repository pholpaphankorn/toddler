import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  estimate,
  features,
  fit,
  percentile,
  pooledHistory,
  registerProject,
  ridge,
  trainingRows,
  type Inputs,
} from "../../../src/domain/timing/model.ts";
import { finishedIssues } from "../../../src/domain/timing/similar.ts";

const MIN = 60000;
// A deterministic pseudo-random noise in about -0.3..0.3.
const noise = (n: number) => (((n * 7919) % 101) / 100 - 0.5) * 0.6;

// A history where minutes grow with complexity, plus noise. Returns the file path.
function history(count: number, dir = mkdtempSync(join(tmpdir(), "model-"))) {
  const lines: object[] = [];
  for (let n = 1; n <= count; n++) {
    const complexity = (n % 5) + 1;
    const minutes = Math.exp(1.5 + 0.5 * complexity + noise(n));
    lines.push({
      event: "picked",
      issue: n,
      at: 0,
      issueText: `task${n} word${n % 7} thing\n- [ ] one\n- [ ] two`,
      labels: n % 2 ? ["parallel-safe"] : [],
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
        openQuestions: n % 3,
        riskyAreas: [],
      },
    });
    lines.push({ event: "landed", issue: n, at: 1 });
  }
  const path = join(dir, "t.jsonl");
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n"));
  return path;
}

const inputsFor = (complexity: number, n = 1000): Inputs => ({
  text: `new${n} thing\n- [ ] a`,
  taskType: "feature",
  complexity,
  expectedLines: 50 * complexity,
  openQuestions: 0,
  labels: [],
  provider: "codex",
});

test("ridge recovers a linear relation", () => {
  const xs = Array.from({ length: 60 }, (_, i) => [i % 12, i % 2]);
  const p = ridge(
    xs,
    xs.map((x) => 2 + 3 * x[0]),
  );
  assert.ok(Math.abs(p([7, 1]) - 23) < 0.5);
});

test("the regression has exactly eight inputs", () => {
  const row = features(1, inputsFor(3), "parallel-safe");
  assert.equal(row.length, 8);
  assert.equal(
    features(1, { ...inputsFor(3), labels: ["parallel-safe"] })[6],
    1,
  );
  assert.equal(features(1, inputsFor(3))[5], 1);
});

test("leave-one-out residuals: one per issue, and the 15th-85th band holds about 70% of them", () => {
  const finished = finishedIssues(history(60));
  const rows = trainingRows(finished);
  assert.equal(rows.length, 60);
  const f = fit(rows)!;
  assert.equal(f.residuals.length, 60);
  const lo = percentile(f.residuals, 0.15);
  const hi = percentile(f.residuals, 0.85);
  const inside = f.residuals.filter((r) => r >= lo && r <= hi).length;
  assert.ok(inside / 60 >= 0.65 && inside / 60 <= 0.8, `${inside}/60`);
  // The model sees complexity, so it must beat guessing the similar estimate alone.
  assert.ok(f.weight > 0.5, `weight ${f.weight}`);
});

test("the band covers most held-out issues and the median is close", () => {
  const all = finishedIssues(history(80));
  const train = all.slice(0, 60);
  const held = all.slice(60);
  let covered = 0;
  for (const h of held) {
    const e = estimate(
      {
        text: h.text,
        taskType: h.rubric!.taskType,
        complexity: h.rubric!.complexity,
        expectedLines: h.rubric!.expectedLines,
        openQuestions: h.rubric!.openQuestions,
        labels: h.labels!,
        provider: h.provider!,
      },
      train,
    )!;
    assert.equal(e.basis, "ridge");
    assert.equal(e.lowConfidence, false);
    assert.ok(e.band[0] < e.median && e.median < e.band[1]);
    if (h.minutes >= e.band[0] && h.minutes <= e.band[1]) covered++;
  }
  assert.ok(covered / held.length >= 0.5, `${covered}/${held.length}`);
});

test("under 10 finished issues the pooled history is used and the estimate is low confidence", () => {
  const own = finishedIssues(history(4));
  const other = finishedIssues(history(60));
  const e = estimate(inputsFor(5), own, [other])!;
  assert.equal(e.basis, "pooled");
  assert.equal(e.lowConfidence, true);
  // Pooled history says complexity 5 takes ~exp(4); the median should be near that, not wild.
  assert.ok(e.median > 20 && e.median < 150, `${e.median}`);
  // Nothing pooled and nothing similar: no estimate rather than a guess.
  assert.equal(estimate(inputsFor(5), own, []), undefined);
});

test("the own estimate weighs n/(n+10) against the pooled one", () => {
  const other = finishedIssues(history(60));
  const base = history(1);
  const none = estimate(inputsFor(5), [], [other])!;
  const one = estimate(inputsFor(5), finishedIssues(base), [other])!;
  // Both are pooled, low confidence, and a tenth of the weight moves little.
  assert.equal(one.basis, "pooled");
  assert.ok(Math.abs(Math.log(one.median / none.median)) < 1);
});

test("pooling reaches only other registered projects", () => {
  const machine = mkdtempSync(join(tmpdir(), "machine-"));
  const mine = history(5);
  const theirs = history(12);
  const stranger = history(7);
  registerProject(mine, machine);
  registerProject(theirs, machine);
  registerProject(theirs, machine);
  const pooled = pooledHistory(mine, machine);
  assert.equal(pooled.length, 1);
  assert.equal(pooled[0].length, 12);
  void stranger;
});
