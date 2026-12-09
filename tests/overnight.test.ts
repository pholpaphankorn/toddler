import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage } from "./runner-fixture.ts";
import { GitHubForge, PushFailed } from "../src/forge.ts";
import { defaults, type Config } from "../src/config.ts";

// The real GitHub deliver, with only the git push scripted: failures go through the real classification.
const realDeliver = (push: (n: number) => void) => {
  let pushes = 0;
  const forge = new GitHubForge(
    "/repo",
    {
      ...defaults,
      autoMerge: true,
      repository: "owner/repo",
      remote: "origin",
    } as Config,
    async () => {
      push(pushes++);
      return "";
    },
    async (_, args = []) => {
      if (args[1] === "list") return "[]";
      if (args[1] === "create") return "https://github.com/owner/repo/pull/1";
      if (args[0] === "api")
        return JSON.stringify({ allow_merge_commit: true });
      if (args[0] === "repo")
        return JSON.stringify({ viewerDefaultMergeMethod: "MERGE" });
      return "";
    },
  );
  return { deliver: forge.deliver.bind(forge), pushes: () => pushes };
};

test("a push failing with ECONNREFUSED does not park the issue and lands once it succeeds", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  const real = realDeliver((n) => {
    if (n < 2) throw new Error("connect ECONNREFUSED 127.0.0.1:443");
  });
  const deliver = runner.forge.deliver;
  runner.forge.deliver = async (input) => {
    const delivered = await real.deliver(input);
    await deliver(input);
    return delivered;
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(real.pushes(), 3);
});

test("a real remote rejection of the push still needs attention as refused", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  const real = realDeliver(() => {
    throw new Error(
      "! [remote rejected] abc -> main (protected branch hook declined)",
    );
  });
  runner.forge.deliver = real.deliver;
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "refused");
});

test("a 403 outside a push or merge is not refused", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  runner.forge.deliver = async () => {
    throw new Error("gh: HTTP 403 secondary rate limit");
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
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

test("a network error enabling auto-merge retries the enable instead of parking", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  const deliver = runner.forge.deliver;
  const poll = runner.forge.poll;
  let failed = false;
  let retried = false;
  runner.forge.deliver = async (input) => {
    if (!failed) {
      failed = true;
      throw new PushFailed(new Error("connect ETIMEDOUT"), true);
    }
    retried = true;
    return deliver(input);
  };
  runner.forge.poll = async (input) =>
    failed && !retried ? { state: "auto-merge-off" } : poll(input);
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
});

test("a permanent push error stops retrying and fails the stage", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  realStage(runner);
  runner.tracker.issues = async () => [issue(1)];
  runner.forge.deliver = async () => {
    throw new PushFailed(new Error("fatal: Authentication failed"));
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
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
