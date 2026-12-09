import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage } from "./runner-fixture.ts";

for (const forge of ["github", "none"] as const)
  test(`a runner fixture completes a trivial ${forge} run`, async () => {
    const { runner, state } = fixture({ forge });
    realStage(runner);
    runner.tracker.issues = async () => [issue(1)];
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  });
