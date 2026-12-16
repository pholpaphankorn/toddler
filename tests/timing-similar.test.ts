import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finishedIssues, similarIssues } from "../src/timing-similar.ts";

const MIN = 60000;
// A fixed history: issues 1-6 share fewer and fewer words with "cache invalidation widget"; the rest are unrelated. Every text also holds common words.
const SIMILAR = [
  "cache invalidation widget",
  "cache invalidation extra2",
  "cache widget extra3 alpha3",
  "cache extra4 beta4 gamma4",
  "invalidation extra5 delta5 eps5 zeta5",
  "widget extra6 eta6 theta6 iota6 kappa6 lambda6",
];
function history(count = 40) {
  const lines: object[] = [];
  for (let n = 1; n <= count; n++) {
    const text = `the and for ${n <= 6 ? SIMILAR[n - 1] : `unrelated${n} topic${n} filler${n}`}`;
    // The picked line as the live recorder writes it.
    lines.push({
      v: 1,
      event: "picked",
      issue: n,
      at: 0,
      issueHash: "h",
      issueText: text,
      labels: [],
      baseSha: "b",
      version: "1",
    });
    // Issue n takes n*10 minutes over two stages.
    lines.push({ event: "stage-start", issue: n, at: 0 });
    lines.push({ event: "stage-end", issue: n, at: n * 5 * MIN });
    lines.push({ event: "stage-start", issue: n, at: 100 * MIN });
    lines.push({ event: "stage-end", issue: n, at: (100 + n * 5) * MIN });
    lines.push({ event: "landed", issue: n, at: 200 * MIN });
  }
  // An unlanded issue is not finished.
  lines.push({ event: "picked", issue: 99, at: 0, issueText: "cache widget" });
  const path = join(mkdtempSync(join(tmpdir(), "toddler-similar-")), "t.jsonl");
  writeFileSync(
    path,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\ntorn{",
  );
  return path;
}

test("the shortlist holds 30 finished issues, and the estimate averages the log minutes of the 5 closest", () => {
  const finished = finishedIssues(history());
  assert.equal(finished.length, 40);
  const got = similarIssues("cache invalidation widget", finished);
  assert.equal(got.shortlist.length, 30);
  // Only issues 1-6 share words; they rank by how much they share.
  const based = got.estimate!.basedOn;
  assert.deepEqual(
    based.map((n) => n.issue),
    [1, 2, 3, 5, 4], // 5 shares "invalidation", rarer than 4's "cache"
  );
  assert.ok(
    based.every(
      (n, i) => n.overlap > 0 && (i === 0 || n.overlap < based[i - 1].overlap),
    ),
  );
  const expected = Math.exp(
    based.reduce((s, n) => s + Math.log(n.issue * 10), 0) / 5,
  );
  assert.ok(Math.abs(got.estimate!.minutes - expected) < 1e-9);
  assert.deepEqual(
    based.map((n) => n.minutes),
    based.map((n) => n.issue * 10),
  );
});

test("the shortlist is every finished issue when fewer than 30 exist", () => {
  const got = similarIssues("cache widget", finishedIssues(history(12)));
  assert.equal(got.shortlist.length, 12);
});

test("an issue sharing no word with any finished issue gets no estimate, but still a shortlist", () => {
  const got = similarIssues("zzzz qqqq", finishedIssues(history()));
  assert.equal(got.estimate, undefined);
  assert.equal(got.shortlist.length, 30);
  assert.equal(similarIssues("cache", []).estimate, undefined);
});
