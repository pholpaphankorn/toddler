import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage, stub } from "./runner-fixture.ts";
import { StageFailure } from "../src/runner.ts";

// A stage that fails with each message in turn, then passes.
const failing = (messages: (string | undefined)[]) => {
  let calls = 0;
  return async () => {
    const message = messages[calls++];
    if (message) throw new StageFailure(message, "stage.log");
    return { sha: "reviewed", verification: "ok", stdout: "" };
  };
};

for (const message of [
  "Sandbox install failed: npm ci",
  "Sandbox setup failed",
  "Idle timeout: no output for 600s",
  "Agent error: exploded",
])
  test(`a stage failure (${message}) re-runs the stage and the issue lands`, async () => {
    const { runner, state } = fixture();
    runner.tracker.issues = async () => [issue(1)];
    const stage = stub(runner);
    const impl = failing([message]);
    stage.impl = async (_job, _provider, role) =>
      role === "review"
        ? {
            sha: "reviewed",
            verification: "ok",
            stdout: (await import("./runner-fixture.ts")).report(),
          }
        : impl();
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
    throw new StageFailure(`failure ${++calls}`, "stage.log");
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

test("5 failures, a pass, then 5 more do not need attention", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  const { report } = await import("./runner-fixture.ts");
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

for (const forge of ["github", "none"] as const)
  test(`a runner fixture completes a trivial ${forge} run`, async () => {
    const { runner, state } = fixture({ forge });
    realStage(runner);
    runner.tracker.issues = async () => [issue(1)];
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  });
