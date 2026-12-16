import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, stub } from "../runner-fixture.ts";
import { classifyForgeError, PushFailed } from "../../src/forge/index.ts";
import { LocalInputError } from "../../src/tracker/index.ts";
import type { Job } from "../../src/runner/index.ts";
import { summarize } from "../../src/outcome.ts";

// Silences the run log for the test.
const quiet = () => {
  const original = console.log;
  console.log = () => {};
  return () => (console.log = original);
};

test("a rate limit sleeps until the reset on the clock, then the run lands everything", async () => {
  const { runner, state } = fixture({ landing: "request" });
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
  // The reset is a whole second, so the wait rounds up by under one second; the second more covers this test's own run time on a busy machine.
  assert.ok(outcome.rateLimitedMs <= 10 * 60_000 + 2000);
  assert.ok(
    summarize(outcome).lines.some((l) => l.startsWith("Rate-limit sleeps: 10")),
  );
});

test("a rate limit whose reset can't be read sleeps 15 minutes", async () => {
  const { runner } = fixture({ landing: "request" });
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
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1), issue(2)];
  const order: string[] = [];
  const impl = stub(runner).impl;
  stub(runner).impl = async (job, provider, role, prompt) => {
    order.push(`stage-${job.number}`);
    return impl(job, provider, role, prompt);
  };
  const hasRequest = runner.forge.hasRequest;
  let failures = 0;
  runner.forge.hasRequest = async (branch) => {
    if (branch.endsWith("-1")) {
      order.push("ask-1");
      if (failures < 2) throw (failures++, new Error("gh: HTTP 502"));
    }
    return hasRequest(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[2].status, "landed");
  assert.equal(failures, 2);
  // Issue 2 went on without waiting for issue 1's retries to finish its stage.
  assert.ok(order.indexOf("stage-2") < order.indexOf("stage-1"));
  assert.ok(order.indexOf("stage-2") > order.indexOf("ask-1"));
});

test("the same call failing nonstop for 1 h ends the run with the reason", async () => {
  const { runner } = fixture({ landing: "request" });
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
  const { runner, state } = fixture({ landing: "request" });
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

test("forge login failure still stops the run when disk space falls low", async () => {
  const { runner } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  let free = 6_000_000_000;
  runner.freeSpace = async () => free;
  runner.clock.wait = async () => {
    runner.interrupted = true;
  };
  let calls = 0;
  runner.forge.base = async () => {
    if (++calls === 1) {
      free = 4_000_000_000;
      throw new Error("gh: please run gh auth login");
    }
    return { branch: "main", ref: "base" };
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    (outcome.stop as { error: Error }).error.message,
    /login expired/,
  );
  assert.equal(calls, 1);
});

test("a rate limit on opening the request sleeps and delivers, not stage-failed", async () => {
  const { runner, state } = fixture({ landing: "request" });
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
  const { runner, state } = fixture({ landing: "request" });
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

// Whether issue 1 is in landing right now.
const landing = (runner: { landingJobs: Set<number> }) =>
  runner.landingJobs.has(1);

test("a transient error on the landing turn's base lookup backs off, not stage-failed", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  const base = runner.forge.base;
  let failed = 0;
  runner.forge.base = async (branch) => {
    // Only a lookup made by the landing turn fails, once the issue is in landing.
    if (landing(runner) && failed++ === 0) throw new Error("gh: HTTP 502");
    return base(branch);
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(failed > 0, true);
  assert.deepEqual(outcome.landed, [1]);
  assert.equal(state.jobs[1].attention, undefined);
});

test("a rate limit holds every new forge call, not just the one that hit it", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1), issue(2)];
  runner.ghCommand = async () =>
    JSON.stringify({
      resources: {
        core: {
          remaining: 0,
          reset: Math.ceil((runner.clock.now() + 10 * 60_000) / 1000),
        },
      },
    });
  let limitedAt: number | undefined;
  const after: number[] = [];
  const poll = runner.forge.poll;
  runner.forge.poll = async (job) => {
    if (limitedAt !== undefined) after.push(runner.clock.now());
    else if (job.branch.endsWith("-1")) {
      limitedAt = runner.clock.now();
      throw new Error("gh: API rate limit exceeded (HTTP 403)");
    }
    return poll(job);
  };
  const deliver = runner.forge.deliver;
  runner.forge.deliver = async (input) => {
    if (limitedAt !== undefined) after.push(runner.clock.now());
    return deliver(input);
  };
  await runner.run("main").finally(restore);
  assert.ok(limitedAt !== undefined);
  assert.ok(after.length > 0);
  assert.ok(Math.min(...after) >= limitedAt + 10 * 60_000 - 1000);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[2].status, "landed");
});

test("a persistent HTTP 500 on delivery ends the run after an hour with the reason", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.forge.deliver = async () => {
    throw new PushFailed(new Error("gh: HTTP 500"));
  };
  const started = runner.clock.now();
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    (outcome.stop as { error: Error }).error.message,
    /failed nonstop for 1 h: gh: HTTP 500/,
  );
  assert.ok(runner.clock.now() - started >= 60 * 60_000);
  assert.equal(state.jobs[1].attention, undefined);
});

test("a base failure and an issue-list failure are separate calls with their own backoff", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const log: string[] = [];
  const original = console.log;
  console.log = (...args) => void log.push(args.join(" "));
  let round = 0;
  const base = runner.forge.base;
  runner.forge.base = async (branch) => {
    if (round === 0) throw (round++, new Error("HTTP 502"));
    return base(branch);
  };
  runner.tracker.issues = async () => {
    if (round === 1) throw (round++, new Error("HTTP 502"));
    return [issue(1)];
  };
  const outcome = await runner
    .run("main")
    .finally(() => (console.log = original));
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.equal(state.jobs[1].status, "landed");
  // Each call starts its own backoff at 1 minute; a shared history would say 2.
  const retries = log.filter((l) => l.includes("trying again"));
  assert.equal(retries.length, 2);
  assert.ok(retries.every((l) => l.includes("in 1 min")));
});

test("a locked base failure keeps a pending auto-merge retry, so no false auto-merge-off", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  const base = runner.forge.base;
  const deliver = runner.forge.deliver;
  let enables = 0;
  let baseFailed = false;
  runner.forge.deliver = async (input) => {
    if (enables++ === 0) throw new PushFailed(new Error("gh: HTTP 502"), true);
    return deliver(input);
  };
  runner.forge.base = async (branch) => {
    if (enables > 0 && !baseFailed && landing(runner)) {
      baseFailed = true;
      throw new Error("gh: HTTP 502");
    }
    return base(branch);
  };
  // While our own enable is pending, the forge shows auto-merge off until delivered.
  const poll = runner.forge.poll;
  runner.forge.poll = async (job) =>
    enables > 0 && enables < 2 ? { state: "auto-merge-off" } : poll(job);
  const outcome = await runner.run("main").finally(restore);
  assert.ok(baseFailed);
  assert.deepEqual(outcome.landed, [1]);
  assert.equal(state.jobs[1].attention, undefined);
});

test("a retry that falls due during the same fill pass is not lost", async () => {
  const { runner, state } = fixture({ landing: "request" });
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1), issue(2)];
  const hasRequest = runner.forge.hasRequest;
  let failed = false;
  runner.forge.hasRequest = async (branch) => {
    if (branch.endsWith("-1") && !failed)
      throw ((failed = true), new Error("gh: HTTP 502"));
    return hasRequest(branch);
  };
  // Issue 2's blocker check outlasts issue 1's 1-minute backoff.
  runner.tracker.blocked = async (item) => {
    if (item.number === 2) await runner.clock.wait(61_000);
    return false;
  };
  await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[2].status, "landed");
});

test("a rate limit on reading the comments sleeps, then the issue goes on", async () => {
  const { runner, state } = fixture({ landing: "request" });
  let now = 1_700_000_000_000;
  runner.clock.now = () => now;
  runner.clock.wait = async (ms, signal) => {
    await new Promise((resolve) => setImmediate(resolve));
    if (!signal?.aborted) now += ms;
  };
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1)];
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  let calls = 0;
  runner.tracker.comments = async () => {
    if (calls++ === 0) throw new Error("gh: HTTP 429");
    return [];
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].status, "landed");
  // The fake clock is shared: a concurrent wait (the poll interval) also moves it, so at least the 15 min.
  assert.ok(outcome.rateLimitedMs >= 15 * 60_000);
});

test("the startup default-branch lookup sleeps on a rate limit instead of ending the session", async () => {
  const { runner } = fixture({ landing: "request" });
  const restore = quiet();
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  const base = runner.forge.base;
  let calls = 0;
  runner.forge.base = async (branch) => {
    if (calls++ === 0) throw new Error("gh: HTTP 429");
    return base(branch);
  };
  const started = runner.clock.now();
  try {
    assert.equal(await runner.defaultBranch(), "main");
  } finally {
    restore();
  }
  assert.ok(runner.clock.now() - started >= 15 * 60_000 - 1000);
  assert.equal(Math.round(runner.rateLimitedMs / 60_000), 15);
});

test("a manual-merge recheck ends the run on an expired login and lands a merged request", async () => {
  const { runner, state } = fixture({ landing: "hold" });
  const restore = quiet();
  const job = (number: number) =>
    ({
      number,
      status: "approved",
      pr: "https://github.com/example/repo/pull/1",
      branch: `toddler/issue-${number}`,
      baseBranch: "main",
      reviewedSha: "reviewed",
    }) as Job;
  state.jobs[1] = job(1);
  runner.forge.poll = async () => ({ state: "landed" });
  await runner.landing.recheck();
  assert.equal(state.jobs[1].status, "landed");
  state.jobs[2] = job(2);
  runner.forge.poll = async () => {
    throw new Error("gh: HTTP 401");
  };
  await assert
    .rejects(runner.landing.recheck(), /login expired/)
    .finally(restore);
});

test("a failing command is classified from its stderr, not from its arguments", () => {
  const command = (stderr: string) =>
    Object.assign(
      new Error(
        "Command failed: gh pr create --title Fix bad credentials error",
      ),
      { stderr },
    );
  assert.equal(classifyForgeError(command("")), "transient");
  assert.equal(classifyForgeError(command("HTTP 502")), "transient");
  assert.equal(
    classifyForgeError(command("HTTP 401: Bad credentials")),
    "auth",
  );
  assert.equal(
    classifyForgeError(command("API rate limit exceeded")),
    "rate-limit",
  );
});

test("planning lets a failing read throw, and a local input error ends the run at once", async () => {
  const { runner } = fixture({ landing: "request" });
  const log: string[] = [];
  const original = console.log;
  console.log = (...args) => void log.push(args.join(" "));
  try {
    runner.tracker.issues = async () => [issue(1)];
    runner.forge.hasRequest = async () => {
      throw new Error("gh: HTTP 502");
    };
    // Not running: no retry text, and the issue is not silently dropped.
    await assert.rejects(runner.candidates(), /HTTP 502/);
    assert.deepEqual(log, []);
    runner.tracker.issues = async () => {
      throw new LocalInputError(new Error("more than one file for issue 1"));
    };
    const started = runner.clock.now();
    const outcome = await runner.run("main");
    assert.equal(outcome.stop.kind, "host-error");
    assert.match(
      (outcome.stop as { error: Error }).error.message,
      /more than one file/,
    );
    assert.ok(runner.clock.now() - started < 1000);
  } finally {
    console.log = original;
  }
});
