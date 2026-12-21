import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreSimilar } from "../../../src/domain/timing/score.ts";
import { analogEstimate } from "../../../src/domain/timing/analogs.ts";

const MIN = 60000;
function history(dir: string) {
  const lines: object[] = [];
  for (let n = 1; n <= 6; n++) {
    lines.push({
      v: 1,
      event: "picked",
      issue: n,
      at: 0,
      issueHash: "h",
      issueText: `the and for cache invalidation widget extra${n}`,
      labels: [],
      baseSha: "b",
      version: "1",
    });
    lines.push({ event: "stage-start", issue: n, at: 0 });
    lines.push({ event: "stage-end", issue: n, at: n * 5 * MIN });
    lines.push({ event: "landed", issue: n, at: 200 * MIN });
  }
  const path = join(dir, "timing.jsonl");
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return path;
}

// Spec 18, time estimates: the scoring agent answers in the block parseScore reads, about the issue and the finished issues it was shown, and is never asked for time.
test("the scoring prompt asks for the score block the scorer reads and carries the issue and history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "score-prompt-"));
  try {
    let prompt = "";
    const score = {
      similar: [1, 2, 3, 4, 5].map((issue) => ({ issue, score: 8 })),
      taskType: "fix",
      complexity: 2,
      expectedFiles: 2,
      expectedLines: 20,
      openQuestions: 0,
      riskyAreas: [],
    };
    const result = await scoreSimilar({
      issue: 100,
      text: "cache widget",
      timingPath: history(dir),
      model: "cheap",
      run: async (p) => {
        prompt = p;
        const tag = /in a <([\w-]+)> block/.exec(p)?.[1];
        assert.equal(tag, "toddler-score");
        return `<${tag}>${JSON.stringify(score)}</${tag}>`;
      },
    });
    assert.deepEqual(result.score, score);
    assert.match(prompt, /Never estimate time\./);
    assert.match(prompt, /Return 5 distinct similar issues\./);
    const data = JSON.parse(prompt.slice(prompt.indexOf("\n{") + 1));
    assert.deepEqual(data.issue, { issue: 100, text: "cache widget" });
    assert.equal(data.finished.length, 6);
    assert.equal(data.anchors.length, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the analog search prompt asks for the JSON array the host verifies and carries the issue text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "analog-prompt-"));
  try {
    let prompt = "";
    const url = "https://github.com/a/b/pull/1";
    const result = await analogEstimate({
      issue: 1,
      text: 'new "quoted" task',
      timingPath: join(dir, "timing.jsonl"),
      finished: [],
      pooled: [
        [
          { issue: 1, text: "small", minutes: 10, added: 10, removed: 0 },
          { issue: 2, text: "large", minutes: 100, added: 100, removed: 0 },
        ],
      ],
      shortlist: [],
      taskType: "feature",
      run: async (p) => {
        prompt = p;
        return JSON.stringify([
          { url, why: "similar", files: 1, added: 10, removed: 0, hours: 1 },
        ]);
      },
      github: async () => ({
        merged_at: "2020-01-02T00:00:00Z",
        created_at: "2020-01-01T00:00:00Z",
        changed_files: 1,
        additions: 10,
        deletions: 0,
      }),
    });
    assert.deepEqual(
      result?.analogs.map((a) => a.url),
      [url],
    );
    assert.match(prompt, /Return JSON only: \[\{"url":/);
    assert.match(prompt, /merged pull requests/);
    assert.ok(prompt.endsWith(`Issue: ${JSON.stringify('new "quoted" task')}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
