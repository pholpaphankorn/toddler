import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue } from "./runner-fixture.ts";
import { PushFailed } from "../src/forge.ts";
import { summarize } from "../src/outcome.ts";

// Silences the run log for the test.
const quiet = () => {
  const original = console.log;
  console.log = () => {};
  return () => (console.log = original);
};

test("a rate limit sleeps until the reset on the clock, then the run lands everything", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.ghCommand = async () =>
    JSON.stringify({
      resources: {
        core: {
          remaining: 0,
          reset: Math.ceil((runner.clock.now() + 10 * 60_000) / 1000),
        },
        graphql: { remaining: 5, reset: 0 },
      },
    });
  const base = runner.forge.base;
  let calls = 0;
  runner.forge.base = async (branch) => {
    if (calls++ === 0)
      throw new Error("gh: API rate limit exceeded (HTTP 403)");
    return base(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].status, "landed");
  assert.deepEqual(outcome.landed, [1]);
  assert.ok(outcome.rateLimitedMs >= 10 * 60_000 - 1000);
  assert.ok(outcome.rateLimitedMs <= 10 * 60_000 + 1000);
  assert.ok(
    summarize(outcome).lines.some((l) => l.startsWith("Rate-limit sleeps: 10")),
  );
});

test("a rate limit whose reset can't be read sleeps 15 minutes", async () => {
  const { runner } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  const base = runner.forge.base;
  let calls = 0;
  runner.forge.base = async (branch) => {
    if (calls++ === 0) throw new Error("HTTP 429");
    return base(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(Math.round(outcome.rateLimitedMs / 60_000), 15);
});

test("an unknown error on one issue's call backs off without holding up other issues", async () => {
  const { runner, state, events } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1), issue(2)];
  const hasRequest = runner.forge.hasRequest;
  let failures = 0;
  runner.forge.hasRequest = async (branch) => {
    if (branch.endsWith("-1") && failures < 2)
      throw (failures++, new Error("gh: HTTP 502"));
    return hasRequest(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[2].status, "landed");
  // Issue 2 started before issue 1 was tried a second time.
  const stages = events.filter((e) => e[0] === "stage");
  assert.equal(stages.length, 4);
  assert.equal(failures, 2);
});

test("the same call failing nonstop for 1 h ends the run with the reason", async () => {
  const { runner } = fixture({ autoMerge: true });
  const log: string[] = [];
  const original = console.log;
  console.log = (...args) => void log.push(args.join(" "));
  runner.tracker.issues = async () => [issue(1)];
  let calls = 0;
  runner.forge.base = async () => {
    calls++;
    throw new Error("gh: HTTP 500");
  };
  const started = runner.clock.now();
  const outcome = await runner
    .run("main")
    .finally(() => (console.log = original));
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    (outcome.stop as { error: Error }).error.message,
    /failed nonstop for 1 h: gh: HTTP 500/,
  );
  assert.ok(runner.clock.now() - started >= 60 * 60_000);
  assert.ok(log.some((l) => l.includes("trying again in 1 min")));
  assert.ok(log.some((l) => l.includes("trying again in 15 min")));
  assert.equal(calls, 8); // at 0, 1, 3, 7, 15, 30, 45, 60 min
});

test("an auth failure ends the run at once with the reason", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  let calls = 0;
  runner.forge.base = async () => {
    calls++;
    throw new Error(
      "gh: To get started with GitHub CLI, please run: gh auth login",
    );
  };
  const started = runner.clock.now();
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    (outcome.stop as { error: Error }).error.message,
    /login expired/,
  );
  assert.equal(calls, 1);
  assert.ok(runner.clock.now() - started < 1000);
  assert.equal(state.jobs[1], undefined);
});

test("a rate limit on opening the request sleeps and delivers, not stage-failed", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  const deliver = runner.forge.deliver.bind(runner.forge);
  let calls = 0;
  // deliverRequest wraps a failed findRequest/openRequest in PushFailed.
  runner.forge.deliver = async (input) => {
    if (calls++ === 0)
      throw new PushFailed(new Error("gh: API rate limit exceeded (HTTP 403)"));
    return deliver(input);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(Math.round(outcome.rateLimitedMs / 60_000), 15);
});

test("a rate limit on hasRequest sleeps, then the issue is asked again and lands", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  const hasRequest = runner.forge.hasRequest;
  let calls = 0;
  runner.forge.hasRequest = async (branch) => {
    if (calls++ === 0) throw new Error("API rate limit exceeded");
    return hasRequest(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.deepEqual(outcome.landed, [1]);
  assert.equal(state.jobs[1].status, "landed");
});

test("a transient error on the landing turn's base lookup backs off, not stage-failed", async () => {
  const { runner, state } = fixture({ autoMerge: true });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  const base = runner.forge.base;
  let calls = 0;
  runner.forge.base = async (branch) => {
    if (calls++ === 0) throw new Error("gh: HTTP 502");
    return base(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.deepEqual(outcome.landed, [1]);
  assert.equal(state.jobs[1].attention, undefined);
});
