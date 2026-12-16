import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finishedIssues, similarIssues } from "../src/timing-similar.ts";

const MIN = 60000;
// A fixed history: issues 1-40 landed. Issues 1-6 are about "cache"; the rest about unrelated words.
function history(count = 40) {
  const lines: object[] = [];
  for (let n = 1; n <= count; n++) {
    const text =
      n <= 6
        ? `cache invalidation widget ${"cache ".repeat(n)}`
        : `unrelated${n} topic${n} filler${n}`;
    lines.push({ event: "picked", issue: n, at: 0, issueText: text });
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
  // Only issues 1-6 share words; the 5 closest are all among them.
  const based = got.estimate!.basedOn;
  assert.equal(based.length, 5);
  assert.ok(based.every((n) => n.overlap > 0 && n.issue <= 6));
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
