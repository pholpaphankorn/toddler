import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Timing } from "../../../src/domain/timing/history.ts";
import {
  calibration,
  calibrationText,
} from "../../../src/domain/timing/calibration.ts";
import { fixture, issue } from "../../runner-fixture.ts";

const read = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, any>);
const temp = () => mkdtempSync(join(tmpdir(), "toddler-calibration-"));

test("a picked issue gets one estimated line that calibration reads back", async () => {
  const path = join(temp(), "t.jsonl");
  const { runner, tracker, fakeStage } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    { timingPath: path },
  );
  const timing = runner.project.timing!;
  // Two finished issues, so a similar estimate exists.
  for (const [n, text] of [
    [8, "Fix the behavior of parsing"],
    [9, "Add unrelated widgets"],
  ] as const) {
    timing.record("picked", n, { issueText: text });
    timing.record("stage-start", n, { at: 0 });
    timing.record("stage-end", n, { at: 600_000 });
    timing.record("landed", n);
  }
  tracker.issues = async () => [issue(1, ["toddler"])];
  fakeStage.score = async (_sha, _provider, _model, prompt) =>
    prompt.startsWith("Search GitHub")
      ? "[]"
      : JSON.stringify({
          similar: [{ issue: 8, score: 5 }],
          taskType: "fix",
          complexity: 1,
          expectedFiles: 1,
          expectedLines: 2,
          openQuestions: 0,
          riskyAreas: [],
        });
  await runner.run("main");
  const estimated = read(path).filter((line) => line.event === "estimated");
  assert.equal(estimated.length, 1);
  assert.equal(estimated[0].issue, 1);
  assert.equal(typeof estimated[0].median, "number");
  assert.equal(estimated[0].scorer, "gpt-5.1-codex-mini");
  assert.equal(typeof estimated[0].rubricVersion, "string");
  assert.equal(calibration(path).estimated, 1);
});

test("calibration keeps estimates and counts actual times within the band", () => {
  const path = join(temp(), "t.jsonl");
  let now = 0;
  const t = new Timing(path, () => now);
  for (const [n, band] of [
    [1, [5, 15]],
    [2, [1, 2]],
  ] as const) {
    t.record("picked", n, { issueText: `issue ${n}` });
    t.record("estimated", n, { median: 10, band, basis: "ridge" });
    now = 0;
    t.record("stage-start", n);
    now = 600_000;
    t.record("stage-end", n);
    t.record("landed", n);
  }
  const c = calibration(path);
  assert.deepEqual(
    [c.estimated, c.landed.length, c.banded, c.within],
    [2, 2, 2, 1],
  );
  assert.equal(c.landed[0].actual, 10);
  assert.equal(
    calibrationText(c),
    "Estimates: 2 issues estimated, 2 landed; 1 of 2 landed actual times within the band",
  );
  assert.equal(read(path).filter((l) => l.event === "estimated").length, 2);
});
