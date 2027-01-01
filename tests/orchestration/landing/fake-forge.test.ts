import {
  fixture,
  scripted,
  config,
  issue,
  parked,
  isolatedIssues,
} from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import "../../../src/adapters/providers/index.ts";

import { quiet } from "../../landing-repo.ts";

test("fake forge: deliver, waiting until auto-merge lands it, and only then do dependents start", async () => {
  const { runner, state, events, tracker, forge, clock } = fixture({
    landing: "request",
  });
  tracker.issues = async () => [issue(1), issue(2)];
  tracker.blocked = async (item, landed) => item.number === 2 && !landed!(1);
  const delivered: string[] = [];
  scripted(
    forge,
    {
      "toddler/issue-1": ["none", "waiting", "waiting", "waiting", "landed"],
      "toddler/issue-2": ["none", "landed"],
    },
    delivered,
  );
  const poll = forge.poll;
  forge.poll = async (job) => {
    const result = await poll(job);
    events.push(["polled", job.branch, result.state]);
    return result;
  };
  const waits: number[] = [];
  clock.wait = async (ms, signal) => {
    // Only landing waits count, not the poll wait armed while a stage runs.
    if (runner.activity.working.length) return parked(signal);
    waits.push(ms);
  };
  const outcome = await runner.run("main");
  assert.deepEqual(delivered, ["reviewed", "reviewed"]);
  assert.deepEqual(waits, Array(5).fill(config.landingPollSeconds * 1000));
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].pr, "https://github.com/example/repo/pull/1");
  const landedAt = events.findIndex(
    (event) => event[0] === "polled" && event[2] === "landed",
  );
  assert.ok(landedAt > 0);
  // Issue 2's stages all come after issue 1 landed.
  assert.equal(
    events.slice(0, landedAt).filter((event) => event[0] === "stage").length,
    2,
  );
  assert.equal(
    events.slice(landedAt).filter((event) => event[0] === "stage").length,
    2,
  );
  assert.equal(state.jobs[2].status, "landed");
  assert.deepEqual(outcome.landed, [1, 2]);
});

test("an issue without a job whose only request is closed is skipped before any agent runs", async () => {
  const { runner, state, events, tracker, forge } = fixture({
    landing: "request",
  });
  tracker.issues = async () => [issue(1)];
  forge.hasRequest = async () => true;
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1], undefined);
  assert.ok(!events.some((event) => event[0] === "stage"));
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

test("fake forge: a refused auto-merge enable ends as auto-merge-off on the next run, not waiting forever", async () => {
  const { runner, state, forge } = fixture({ landing: "request" });
  forge.deliver = async () => ({
    state: "refused",
    reason: "Could not enable auto-merge on pr: not allowed",
  });
  // The request stays open without auto-merge: a real poll reads that as auto-merge-off.
  const polls = ["none", "auto-merge-off"] as const;
  let polled = 0;
  forge.poll = async () => ({ state: polls[polled++] });
  const issues = isolatedIssues(runner);
  await issues.work(issue(1), "main");
  assert.equal(await quiet(() => issues.land(issue(1))), "attention");
  assert.equal(state.jobs[1].attention?.reason, "refused");
  // Next run: attend clears the attention, the poll sets it again.
  assert.equal(await quiet(() => issues.land(issue(1))), "attention");
  assert.equal(state.jobs[1].attention?.reason, "auto-merge-off");
  assert.equal(polled, 2);
});
