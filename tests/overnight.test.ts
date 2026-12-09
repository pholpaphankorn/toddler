import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage } from "./runner-fixture.ts";
import { PushFailed } from "../src/forge.ts";

test("a push failing with ECONNREFUSED does not park the issue and lands once it succeeds", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  const deliver = runner.forge.deliver;
  let pushes = 0;
  runner.forge.deliver = async (input) => {
    if (pushes++ < 2) throw new PushFailed(new Error("connect ECONNREFUSED"));
    return deliver(input);
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(pushes, 3);
});

test("a real remote rejection of the push still needs attention as refused", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  runner.forge.deliver = async () => ({
    state: "refused",
    reason: "Push was rejected: ! [remote rejected] main (protected branch)",
  });
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "refused");
});

test("a landing poll that fails twice then succeeds lands the request", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  const poll = runner.forge.poll;
  let failures = 0;
  runner.forge.poll = async (input) => {
    const polled = await poll(input);
    if (polled.state === "none" || failures >= 2) return polled;
    failures++;
    throw new Error("gh: HTTP 502");
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(failures, 2);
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
