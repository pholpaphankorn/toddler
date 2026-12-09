import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue } from "./runner-fixture.ts";

test("a runner fixture completes a trivial run", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1].status, "approved");
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});
