import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { analogEstimate } from "../src/timing-analogs.ts";

test("validates analogs and estimates from change size", async () => {
  const links = [1, 2, 3, 4].map((n) => `https://github.com/a/b/pull/${n}`);
  const dir = mkdtempSync(join(process.cwd(), ".analog-test-"));
  let searches = 0;
  const args = {
    issue: 9,
    text: "new widget",
    timingPath: join(dir, "timing.jsonl"),
    finished: [
      { issue: 1, text: "old", minutes: 10, added: 10, removed: 0 },
      { issue: 2, text: "other", minutes: 100, added: 100, removed: 0 },
    ],
    shortlist: [],
    taskType: "feature",
    run: async () => {
      searches++;
      return JSON.stringify(
        links.map((url) => ({
          url,
          why: "widget",
          files: 2,
          added: 10,
          removed: 0,
          hours: 48,
        })),
      );
    },
    github: async (url: string) => {
      if (url === links[1]) throw new Error("404");
      return {
        merged_at: url === links[2] ? null : "2020-01-02T00:00:00Z",
        created_at: "2020-01-01T00:00:00Z",
        changed_files: 2,
        additions: url === links[3] ? 11 : 10,
        deletions: 0,
      };
    },
  };
  const result = await analogEstimate(args);
  assert.equal(result?.basis, "analogs");
  assert.deepEqual(
    result?.analogs.map((a) => a.url),
    [links[0]],
  );
  assert.deepEqual(result?.dropped, links.slice(1));
  assert.ok(Math.abs(result!.minutes! - 10) < 1e-8);
  assert.equal(result?.analogs[0].hours, 24);
  await analogEstimate(args);
  assert.equal(searches, 1);
  await analogEstimate({ ...args, text: "changed" });
  assert.equal(searches, 2);
  await analogEstimate({
    ...args,
    shortlist: [1, 2, 3].map((issue) => ({ issue, overlap: 0.3, minutes: 1 })),
    finished: [
      ...args.finished,
      {
        issue: 3,
        text: "done",
        minutes: 1,
        rubric: {
          taskType: "feature",
          complexity: 1,
          expectedLines: 1,
          openQuestions: 0,
          picks: [],
        },
      },
    ],
  });
  assert.equal(searches, 2);
  rmSync(dir, { recursive: true });
});
