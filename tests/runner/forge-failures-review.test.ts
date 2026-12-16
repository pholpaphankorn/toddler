import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, stub } from "../runner-fixture.ts";
import { PushFailed } from "../../src/forge/index.ts";
import type { Job } from "../../src/runner/index.ts";

const quiet = () => {
  const original = console.log;
  console.log = () => {};
  return () => (console.log = original);
};

test("a hasRequest failure as the forge goes offline waits for the network and asks again, not host-error", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  let online = true;
  runner.probe = async () => online;
  const hasRequest = runner.forge.hasRequest;
  let calls = 0;
  runner.forge.hasRequest = async (branch) => {
    if (calls++ === 0) {
      online = false;
      setTimeout(() => (online = true), 0);
      throw new Error("gh: connection reset");
    }
    return hasRequest(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.notEqual(outcome.stop.kind, "host-error");
  assert.equal(state.jobs[1].status, "landed");
});

test("a persistent HTTP 500 on one manual-merge recheck does not hold up healthy work", async () => {
  const { runner, state } = fixture({ landing: "hold" });
  const restore = quiet();
  // Read real prompts before the fake clock can advance an hour during file I/O.
  const prompts = {
    implementation: await runner.prompt("implementation"),
    review: await runner.prompt("review"),
  };
  runner.prompt = async (role) => prompts[role as keyof typeof prompts];
  state.jobs[1] = {
    number: 1,
    status: "approved",
    pr: "https://github.com/example/repo/pull/1",
    branch: "toddler/issue-1",
    baseBranch: "main",
    reviewedSha: "reviewed",
  } as Job;
  runner.tracker.issues = async () => [issue(2)];
  const poll = runner.forge.poll;
  runner.forge.poll = async (job) => {
    if (job.branch.endsWith("-1")) throw new Error("gh: HTTP 500");
    return poll(job);
  };
  const outcome = await runner.run("main").finally(restore);
  // Issue 2 was worked while issue 1's recheck backed off.
  assert.equal(state.jobs[2].status, "approved");
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    (outcome.stop as { error: Error }).error.message,
    /recheck #1 has failed nonstop for 1 h/,
  );
});

test("a transient comments failure gives the slot back, so another issue runs meanwhile", async () => {
  const { runner, state } = fixture({
    landing: "request",
    maxParallelIssues: 1,
  });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1), issue(2)];
  const order: string[] = [];
  const impl = stub(runner).impl;
  stub(runner).impl = async (job, provider, role, prompt) => {
    if (role === "implementation") order.push(`stage-${job.number}`);
    return impl(job, provider, role, prompt);
  };
  let failed = false;
  runner.tracker.comments = async (item) => {
    if (item.number === 1 && !failed)
      throw ((failed = true), new Error("HTTP 502"));
    return [];
  };
  await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[2].status, "landed");
  assert.ok(order.indexOf("stage-2") < order.indexOf("stage-1"));
});

test("a rate limit another call starts before delivery holds the delivery too", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  const base = runner.forge.base;
  let limitedAt: number | undefined;
  runner.forge.base = async (branch) => {
    const result = await base(branch);
    // Another poll hits the limit after landing's last base lookup, before the delivery call.
    if (limitedAt === undefined && state.jobs[1]?.status === "approved") {
      limitedAt = runner.clock.now();
      void runner.forgeFailed("poll #9", new Error("HTTP 429"));
    }
    return result;
  };
  let deliveredAt: number | undefined;
  const deliver = runner.forge.deliver;
  runner.forge.deliver = async (input) => {
    deliveredAt ??= runner.clock.now();
    return deliver(input);
  };
  await runner.run("main").finally(restore);
  assert.ok(limitedAt !== undefined && deliveredAt !== undefined);
  assert.ok(deliveredAt >= limitedAt + 15 * 60_000 - 1000);
});

test("a delivery whose answer was lost is reconciled with the request it opened, not parked", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  let attempts = 0;
  runner.forge.deliver = async () => {
    if (attempts++ === 0) throw new PushFailed(new Error("timeout"));
    return { state: "waiting", url: "https://github.com/example/repo/pull/1" };
  };
  // The first delivery opened the request but its answer was lost: it sits without auto-merge until delivered again.
  runner.forge.poll = async () => ({
    state: attempts === 0 ? "none" : attempts > 1 ? "landed" : "auto-merge-off",
  });
  await runner.run("main").finally(restore);
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "landed");
});

test("an expired login cancels active stages instead of waiting for them", async () => {
  const { runner, quotas } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  let stopped = 0;
  quotas.stop = () => void stopped++;
  runner.forge.poll = async () => {
    throw new Error("gh: HTTP 401");
  };
  await runner.run("main").finally(restore);
  assert.ok(stopped > 0);
});

test("forge none surfaces a local startup error at once, without backing off", async () => {
  const { runner } = fixture({ forge: "none", issues: "files" });
  const restore = quiet();
  runner.forge.base = async () => {
    throw new Error("Check out a branch for local issues to start from");
  };
  const started = runner.clock.now();
  await assert
    .rejects(runner.defaultBranch(), /Check out a branch/)
    .finally(restore);
  assert.ok(runner.clock.now() - started < 1000);
});

test("defaultBranch reads the parent control rules from the run's real base ref", async () => {
  const { runner } = fixture({});
  const refs: string[] = [];
  runner.readRules = (ref) => {
    refs.push(ref);
    return undefined;
  };
  const base = await runner.forge.base("main");
  await runner.defaultBranch();
  assert.deepEqual(refs, [base.ref]);
});
