import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, issue, report, type Seams } from "../runner-fixture.ts";
import type { Job } from "../../src/orchestration/runner/index.ts";
import { fakeClock } from "../fakes.ts";
import { renderSummary, writeSummary } from "../../src/domain/outcome/index.ts";
import { summarize, type RunOutcome } from "../../src/domain/outcome/index.ts";

const MIN = 60_000;
const stageMinutes = 180;

// A run whose deadline is `minutes` from the fake clock's now.
function timed(minutes: number, seams: Seams = {}) {
  const clock = fakeClock();
  const h = fixture(
    {},
    { clock, deadline: clock.now() + minutes * MIN, ...seams },
  );
  h.tracker.issues = async () => [issue(1)];
  return h;
}

test("a stage whose timeout does not fit before the deadline is not started", async () => {
  const h = timed(stageMinutes - 1);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "deadline" });
  assert.equal(
    h.events.filter((e) => e[0] === "stage").length,
    0,
    "no stage started",
  );
  assert.equal(summarize(outcome).exitCode, 0);
});

test("a stage whose timeout fits before the deadline is started", async () => {
  const h = timed(stageMinutes + 60);
  await h.runner.run("main");
  assert.ok(h.events.some((e) => e[0] === "stage"));
});

test("at the deadline a running stage finishes and the run exits without error", async () => {
  const h = timed(stageMinutes + 600);
  let finished = false;
  h.fakeStage.impl = async (_job, _provider, role) => {
    // The stage outlasts the deadline; the clock passes it while the stage runs.
    await h.clock.wait((stageMinutes + 700) * MIN);
    finished = true;
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  const outcome = await h.runner.run("main");
  assert.ok(finished, "the running stage was let finish");
  assert.deepEqual(outcome.stop, { kind: "deadline" });
  assert.equal(summarize(outcome).exitCode, 0);
  assert.equal(outcome.attention.length, 0);
});

test("a landing still waiting when the deadline passes ends the run instead of holding it open", async () => {
  let stoppedWaiting = false;
  const h = timed(stageMinutes + 60, {
    landing: {
      land: () => (_issue, signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => {
            stoppedWaiting = true;
            resolve(undefined);
          }),
        ),
    },
  });
  h.state.jobs[1] = {
    number: 1,
    status: "landing",
    reviewRounds: 0,
    mergeFixRounds: 0,
  } as Job;
  const outcome = await h.runner.run("main");
  assert.ok(stoppedWaiting, "the landing wait was aborted at the deadline");
  assert.deepEqual(outcome.stop, { kind: "deadline" });
  assert.equal(outcome.attention.length, 0);
  assert.equal(h.state.jobs[1].status, "landing");
});

// Quota sleeping for everyone, one issue held back.
const quotaStopped = (h: ReturnType<typeof fixture>) => {
  Object.assign(h.quotas, {
    available: () => false,
    sleeps: () => [{ kind: "condition", reason: "five-hour window low" }],
  });
};

test("in server mode stopped quota ends the run without sleeping", async () => {
  const h = fixture({}, { server: true });
  h.tracker.issues = async () => [issue(1)];
  quotaStopped(h);
  const waits: number[] = [];
  const wait = h.clock.wait;
  h.clock.wait = async (ms, signal) => {
    waits.push(ms);
    await wait(ms, signal);
  };
  const outcome = await h.runner.run("main");
  assert.equal(outcome.stop.kind, "waiting-on-quota");
  assert.equal(waits.length, 0, "never slept");
  assert.equal(summarize(outcome).exitCode, 2);
});

test("a host sleep that would pass the last stage start ends the run", async () => {
  const h = timed(stageMinutes + 60);
  quotaStopped(h);
  const waits: number[] = [];
  const wait = h.clock.wait;
  h.clock.wait = async (ms, signal) => {
    waits.push(ms);
    await wait(ms, signal);
  };
  const outcome = await h.runner.run("main");
  assert.equal(waits.filter((ms) => ms > 61 * MIN).length, 0);
  assert.ok(["deadline", "waiting-on-quota"].includes(outcome.stop.kind));
});

test("in host mode stopped quota still sleeps", async () => {
  const h = fixture();
  h.tracker.issues = async () => [issue(1)];
  quotaStopped(h);
  let slept = 0;
  const wait = h.clock.wait;
  h.clock.wait = async (ms, signal) => {
    slept++;
    // Quota returns once the run has slept.
    Object.assign(h.quotas, { available: () => true, sleeps: () => [] });
    await wait(ms, signal);
  };
  const outcome = await h.runner.run("main");
  assert.ok(slept > 0);
  assert.notEqual(outcome.stop.kind, "waiting-on-quota");
});

const base: RunOutcome = {
  stop: { kind: "no-available-issues" },
  sleptMs: 0,
  offlineMs: 0,
  quotaUnverified: [],
  rateLimitedMs: 0,
  landed: [],
  waiting: [],
  attention: [],
};

test("the process exit status is 0 for landed, 1 for attention, 2 for waiting on quota", () => {
  const cases: [RunOutcome, number][] = [
    [{ ...base, landed: [1] }, 0],
    [
      {
        ...base,
        attention: [{ number: 2, reason: "failed", detail: "verify failed" }],
      },
      1,
    ],
    [{ ...base, stop: { kind: "waiting-on-quota" }, quotaHeld: [3] }, 2],
  ];
  for (const [outcome, want] of cases) {
    const script = `
      import { runSession } from ${JSON.stringify(new URL("../../src/orchestration/run/run-session.ts", import.meta.url).href)};
      import { RunLog } from ${JSON.stringify(new URL("../../src/orchestration/run/run-log.ts", import.meta.url).href)};
      const dir = ${JSON.stringify(mkdtempSync(join(tmpdir(), "toddler-exit-")))};
      await runSession({
        runner: {
          pids: { startTime: async () => undefined },
          stop: { stopping: new AbortController(), forced: new AbortController() },
          hooks: {},
          sweep: async () => {},
          waitUntilReady: async () => true,
          waitForLockDisk: async () => true,
          retryDisk: (action) => action(),
          run: async () => (${JSON.stringify(outcome)}),
        },
        quotas: { stop() {} },
        lockPath: dir + "/lock",
        log: new RunLog(dir + "/run.log"),
        version: "t",
        providers: [],
        baseBranch: async () => "main",
        notify: () => {},
      });`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8" },
    );
    assert.equal(result.status, want, result.stderr);
  }
});

test("the summary goes to GITHUB_STEP_SUMMARY when set, else to a named file, with each issue's outcome and reason", () => {
  const outcome: RunOutcome = {
    ...base,
    stop: { kind: "waiting-on-quota" },
    landed: [1],
    waiting: [
      {
        number: 2,
        ref: "https://example.test/pr/2",
        reason: "Parent Controls rules are waiting for phol to merge",
      },
    ],
    quotaHeld: [3],
    attention: [
      {
        number: 4,
        reason: "verify failed",
        detail: "first line\nTRANSCRIPT sk-secret-token",
        log: "/logs/x",
      },
    ],
  };
  const dir = mkdtempSync(join(tmpdir(), "toddler-summary-"));
  const set = join(dir, "step.md");
  assert.equal(
    writeSummary(outcome, dir, "t", { GITHUB_STEP_SUMMARY: set }),
    set,
  );
  const named = writeSummary(outcome, dir, "t", {});
  assert.equal(named, join(dir, ".sandcastle/logs/summary-t.md"));
  for (const path of [set, named]) {
    const text = readFileSync(path, "utf8");
    assert.match(text, /#1: landed/);
    assert.match(text, /#2: waiting on you \(https:\/\/example.test\/pr\/2\)/);
    assert.match(text, /Parent Controls rules are waiting for phol to merge/);
    assert.match(text, /#3: waiting on quota/);
    assert.match(text, /#4: verify failed: first line/);
  }
  assert.doesNotMatch(renderSummary(outcome), /TRANSCRIPT|sk-secret/);
});

test("a token on the first line of an attention detail is redacted, and a cut-off landing is listed", () => {
  const token = "ghs_" + "a".repeat(30);
  const text = renderSummary({
    ...base,
    attention: [{ number: 5, reason: "x", detail: `failed with ${token}` }],
    cutOff: [6],
  });
  assert.doesNotMatch(text, /ghs_/);
  assert.match(text, /#6: landing cut off \(the run ended\)/);
  assert.match(
    renderSummary({ ...base, cutOff: [6], stop: { kind: "deadline" } }),
    /#6: landing cut off \(the --for deadline\)/,
  );
});

test("in server mode a pending forge backoff does not make a quota-sleeping run sleep", async () => {
  const h = fixture({}, { server: true });
  h.tracker.issues = async () => [issue(1)];
  quotaStopped(h);
  void h.runner.outage.forgeFailed("poll #9", new Error("HTTP 500"));
  const waits: number[] = [];
  const wait = h.clock.wait;
  h.clock.wait = async (ms, signal) => {
    waits.push(ms);
    await wait(ms, signal);
  };
  const outcome = await h.runner.run("main");
  assert.equal(outcome.stop.kind, "waiting-on-quota");
  assert.equal(waits.length, 0, "never slept");
});
