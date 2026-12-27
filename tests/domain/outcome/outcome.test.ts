import test from "node:test";
import assert from "node:assert/strict";
import {
  summarize,
  type RunOutcome,
} from "../../../src/domain/outcome/index.ts";

const outcome = (over: Partial<RunOutcome> = {}): RunOutcome => ({
  stop: { kind: "no-available-issues" },
  sleptMs: 0,
  offlineMs: 0,
  quotaUnverified: [],
  rateLimitedMs: 0,
  landed: [],
  waiting: [],
  attention: [],
  ...over,
});

test("each stop reason has its line", () => {
  const first = (stop: RunOutcome["stop"]) =>
    summarize(outcome({ stop })).lines[0];
  assert.equal(
    first({ kind: "no-available-issues" }),
    "Stopped: no available issues.",
  );
  assert.equal(
    first({ kind: "no-provider-quota" }),
    "Stopped: no provider has verified quota above its sleep thresholds.",
  );
  assert.equal(first({ kind: "interrupted" }), "Stopped: run interrupted.");
  assert.equal(
    first({ kind: "interrupted-while-sleeping" }),
    "Stopped: run interrupted while sleeping.",
  );
  assert.equal(
    first({ kind: "host-error", error: new Error("disk full") }),
    "Stopped: disk full",
  );
});

test("an empty run says none and exits 0", () => {
  assert.deepEqual(summarize(outcome()), {
    lines: [
      "Stopped: no available issues.",
      "Landed this run: none",
      "Waiting on you: none",
      "Needs attention: none",
    ],
    exitCode: 0,
  });
});

test("the slept line appears only when the run slept, in rounded minutes", () => {
  assert.ok(
    !summarize(outcome()).lines.some((line) => line.startsWith("Slept")),
  );
  assert.equal(
    summarize(outcome({ sleptMs: 11 * 60_000 + 20_000 })).lines[1],
    "Slept: 11 min in total",
  );
  assert.equal(
    summarize(outcome({ sleptMs: 11 * 60_000 + 40_000 })).lines[1],
    "Slept: 12 min in total",
  );
});

test("landed, waiting and attention jobs are listed", () => {
  const { lines, exitCode } = summarize(
    outcome({
      landed: [2, 1],
      waiting: [
        { number: 3, ref: "https://example.test/pull/3" },
        { number: 4, ref: "toddler/issue-4" },
      ],
      attention: [
        {
          number: 5,
          reason: "stage-failed",
          detail: "broke\nlots\nof test output",
          log: "a.log",
        },
        { number: 6, reason: "refused", detail: "denied" },
      ],
    }),
  );
  assert.deepEqual(lines.slice(1), [
    "Landed this run: #2, #1",
    "Waiting on you: #3 https://example.test/pull/3, #4 toddler/issue-4",
    "Needs attention: #5 stage-failed: broke (full output: a.log), #6 refused: denied",
  ]);
  assert.equal(exitCode, 1);
});

test("only attention jobs make the exit code 1", () => {
  assert.equal(
    summarize(outcome({ landed: [1], waiting: [{ number: 2, ref: "b" }] }))
      .exitCode,
    0,
  );
});

test("the summary lists jobs waiting on uncommitted base edits", () => {
  const { lines, exitCode } = summarize(
    outcome({ uncommitted: [{ number: 7, paths: ["work"] }] }),
  );
  assert.ok(lines.includes("Waiting on uncommitted base edits: #7 (work)"));
  assert.equal(exitCode, 0);
});

test("the summary names the provider waiting on a quota back-off", () => {
  const { lines } = summarize(outcome({ quotaBackoff: ["claude"] }));
  assert.ok(lines.includes("Waiting for quota back-off: claude"));
});
