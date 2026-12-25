// The captain's ask (SCR-148): verify the implementation head alongside its review, and let a head through only when both pass.
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, report } from "../../runner-fixture.ts";
import type { Verified } from "../../../src/orchestration/stage/index.ts";
import { withConsole } from "../../capture-console.ts";

const changes = () => report("changes_requested");

function run(overrides = {}) {
  const made = fixture({ forge: "none", landing: "request", ...overrides });
  made.tracker.issues = async () => [issue(1)];
  const prompts: string[] = [];
  const impl = made.fakeStage.impl;
  made.fakeStage.impl = async (job, provider, role, prompt) => {
    if (role === "implementation") prompts.push(prompt);
    return impl(job, provider, role, prompt);
  };
  return { ...made, prompts };
}

test("verify and the review of the same head run at the same time, and the head lands once both pass", async () => {
  const { runner, state, fakeStage } = run();
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };
  const started = { review: gate(), verify: gate() };
  const verified: string[] = [];
  const impl = fakeStage.impl;
  // Each waits for the other to have started, so a run in sequence never finishes.
  fakeStage.impl = async (job, provider, role, prompt) => {
    if (role === "review") {
      started.review.open();
      await started.verify.opened;
    }
    return impl(job, provider, role, prompt);
  };
  fakeStage.verify = async (_job, sha) => {
    if (state.jobs[1].status === "review") {
      verified.push(sha);
      started.verify.open();
      await started.review.opened;
    }
    return { passed: true };
  };
  await runner.run("main");
  assert.deepEqual(verified, ["reviewed"]);
  assert.equal(state.jobs[1].status, "landed");
});

test("a failing verify discards an approving verdict and sends the job back with the verify output, counting one failed stage", async () => {
  const { runner, state, fakeStage, prompts } = run();
  const failures: (number | undefined)[] = [];
  let verifies = 0;
  fakeStage.verify = async () => {
    if (state.jobs[1].status !== "review") return { passed: true };
    failures.push(state.jobs[1].failedStages);
    return verifies++
      ? { passed: true }
      : { passed: false, output: "not ok 1 - flaky" };
  };
  await runner.run("main");
  assert.deepEqual(failures, [0, 1]);
  assert.equal(prompts.length, 2);
  assert.match(
    prompts[1],
    /verification failed: make check[\s\S]*not ok 1 - flaky/,
  );
  assert.equal(state.jobs[1].reviewRounds, 0);
  assert.equal(state.jobs[1].status, "landed");
});

test("a failing verify discards a changes-requested verdict too: its findings are not sent to the implementer", async () => {
  const { runner, state, fakeStage, prompts } = run();
  let reviews = 0;
  const impl = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
    const result = await impl(job, provider, role, prompt);
    return role === "review" && !reviews++
      ? { ...result, stdout: changes() }
      : result;
  };
  let verifies = 0;
  fakeStage.verify = async () =>
    state.jobs[1].status === "review" && !verifies++
      ? { passed: false, output: "boom" }
      : { passed: true };
  await runner.run("main");
  assert.doesNotMatch(prompts[1], /Fix incorrect handling/);
  assert.equal(state.jobs[1].reviewRounds, 0);
});

test("verify failures reaching maxFailedStages leave the issue needing attention, never approved", async () => {
  const { runner, state, fakeStage, prompts } = run({ maxFailedStages: 2 });
  fakeStage.verify = async () => ({ passed: false, output: "still red" });
  await withConsole("error", () => runner.run("main"));
  assert.equal(prompts.length, 2);
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.notEqual(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].reviewedSha, undefined);
});

test("a review that re-runs on the head that already passed verify does not verify it again", async () => {
  const { runner, state, fakeStage } = run();
  const verified: string[] = [];
  fakeStage.verify = async (_job, sha): Promise<Verified> => {
    if (state.jobs[1].status === "review") verified.push(sha);
    return { passed: true };
  };
  const impl = fakeStage.impl;
  let reviews = 0;
  fakeStage.impl = async (job, provider, role, prompt) =>
    role === "review" && !reviews++
      ? { sha: "reviewed", stdout: "no report block", verification: "" }
      : impl(job, provider, role, prompt);
  await runner.run("main");
  assert.equal(reviews, 2);
  assert.deepEqual(verified, ["reviewed"]);
});

test("no verify command: no verify run is started and the review decides alone", async () => {
  const { runner, state, fakeStage } = run({ verify: "" });
  let verifies = 0;
  fakeStage.verify = async () => (verifies++, { passed: false, output: "x" });
  await runner.run("main");
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(verifies, 0);
});
