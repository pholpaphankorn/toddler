import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage, report, stub } from "./runner-fixture.ts";
import { StageFailure } from "../src/runner.ts";
import { REVIEWER_MODIFIED } from "../src/stage.ts";
import type { Config } from "../src/config.ts";

// A stage that fails with each message in turn, then passes.
const failing = (messages: (string | undefined)[]) => {
  let calls = 0;
  return async () => {
    const message = messages[calls++];
    if (message) throw new StageFailure(message, "stage.log", undefined, true);
    return { sha: "reviewed", verification: "ok", stdout: "" };
  };
};

type Sandbox = Record<string, any>;
// Each kind comes from the real Stage over a fake sandcastle that fails once in the matching place.
const failExec = (match: (command: string) => boolean) => (s: Sandbox) => {
  let failed = false;
  s.exec = async (command: string) => {
    const bad = match(command) && !failed;
    if (bad) failed = true;
    return { exitCode: bad ? 1 : 0, stdout: "", stderr: "" };
  };
};
const failRun = (message: string) => (s: Sandbox) => {
  let failed = false;
  const run = s.run;
  s.run = async (options: { name: string }) => {
    if (!failed && !options.name.endsWith("review")) {
      failed = true;
      throw new Error(message);
    }
    return run(options);
  };
};
const kinds: [string, Partial<Config>, (s: Sandbox) => void][] = [
  ["install failure", { install: "npm ci" }, failExec((c) => c === "npm ci")],
  ["setup failure", {}, failExec((c) => c.startsWith("umask"))],
  ["idle timeout", {}, failRun("Idle timeout: no output for 600s")],
  ["non-limit agent error", {}, failRun("Agent error: exploded")],
];

for (const [kind, overrides, arrange] of kinds)
  test(`a real stage ${kind} re-runs the stage and the issue lands`, async () => {
    const { runner, state } = fixture(overrides);
    runner.tracker.issues = async () => [issue(1)];
    const sandbox: Sandbox = {
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      run: async ({ name }: { name: string }) => ({
        stdout: name.endsWith("review") ? report() : "done",
      }),
    };
    arrange(sandbox);
    const agent = (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    });
    realStage(runner, {
      codex: agent,
      claudeCode: agent,
      createSandbox: async ({ branch }: { branch: string }) => ({
        ...sandbox,
        worktreePath: `/fixture/${branch}`,
      }),
    });
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(state.jobs[1].attention, undefined);
    assert.equal(state.jobs[1].failedStages, 0);
    assert.equal(state.jobs[1].reviewRounds, 0);
    assert.deepEqual(outcome.attention, []);
  });

test("6 failures in a row need attention as stage-failed with the last failure", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let calls = 0;
  stub(runner).impl = async () => {
    throw new StageFailure(`failure ${++calls}`, "stage.log", undefined, true);
  };
  await runner.run("main");
  assert.equal(calls, 6);
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(state.jobs[1].attention?.detail, "failure 6");
  assert.equal(state.jobs[1].reviewRounds, 0);
  // A new run retries with a fresh budget.
  state.jobs[1].attention!.at = "2000-01-01";
  await runner.run("main");
  assert.equal(calls, 12);
});

test("a non-plain failure such as a failed verify pauses at once with its log", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let calls = 0;
  stub(runner).impl = async () => {
    calls++;
    throw new StageFailure("Verification failed", "test log");
  };
  await runner.run("main");
  assert.equal(calls, 1);
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(state.jobs[1].attention?.detail, "Verification failed");
  assert.equal(state.jobs[1].failedStages ?? 0, 0);
});

test("5 failures, a pass, then 5 more do not need attention", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  const impl = failing([
    ...Array(5).fill("boom"),
    undefined,
    ...Array(5).fill("boom"),
  ]);
  let reviews = 0;
  stub(runner).impl = async (_job, _provider, role) => {
    if (role === "implementation") return impl();
    // First review rejects so implementation runs again, then approves.
    return {
      sha: "reviewed",
      verification: "ok",
      stdout: report(reviews++ ? "approved" : "changes_requested"),
    };
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].reviewRounds, 1);
});

test("a reviewer that modified commits is not re-run; the issue needs attention", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let reviews = 0;
  stub(runner).impl = async (_job, _provider, role) => {
    if (role === "implementation")
      return { sha: "head", verification: "ok", stdout: "" };
    reviews++;
    throw new StageFailure(REVIEWER_MODIFIED, "stage.log");
  };
  await runner.run("main");
  assert.equal(reviews, 1);
  assert.equal(state.jobs[1].attention?.detail, REVIEWER_MODIFIED);
});

test("re-entering a job within one run keeps its failedStages", async () => {
  const { runner, state } = fixture();
  const target = issue(1);
  runner.tracker.issues = async () => [target];
  await runner.run("main");
  const job = state.jobs[1];
  job.failedStages = 2;
  runner.retried.clear(); // a new run
  await runner.attend(target, job, async () => {});
  assert.equal(job.failedStages, 0);
  job.failedStages = 2;
  await runner.attend(target, job, async () => {}); // same run, e.g. after quota returns
  assert.equal(job.failedStages, 2);
});

for (const forge of ["github", "none"] as const)
  test(`a runner fixture completes a trivial ${forge} run`, async () => {
    const { runner, state } = fixture({ forge });
    realStage(runner);
    runner.tracker.issues = async () => [issue(1)];
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  });
