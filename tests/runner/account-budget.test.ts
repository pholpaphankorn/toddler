import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, issue } from "../runner-fixture.ts";
import type { Job } from "../../src/runner/index.ts";
import { MachineStore } from "../../src/machine.ts";
import { AccountBudget } from "../../src/forge/index.ts";

// Two runners over one machine folder and one account; the budget's clock is virtual and sleeping advances it.
function twoRuns(caps = { rest: 100, graphql: 100 }) {
  const dir = mkdtempSync(join(tmpdir(), "acct-"));
  const clock = { t: 5_000_000_000_000 };
  const sleeps: number[] = [];
  const make = () => {
    const { runner } = fixture({ landing: "request" });
    runner.account = new AccountBudget({
      store: new MachineStore({ dir, pids: { startTime: async () => "x" } }),
      account: "octo",
      caps,
      now: () => clock.t,
    });
    // A hold waits through the run's own clock, which here is the budget's virtual one.
    runner.clock.now = () => clock.t;
    runner.clock.wait = async (ms) => {
      sleeps.push(ms);
      clock.t += ms;
    };
    runner.retrying = true;
    return runner;
  };
  return { clock, sleeps, a: make(), b: make() };
}

// The runner's own forge sits behind the budget view; the test double goes on the raw forge.
const raw = (runner: object) =>
  (runner as unknown as { rawForge: { base: unknown } }).rawForge;

test("budgeted forge calls charge the account budget", async () => {
  const { clock, sleeps, a, b } = twoRuns({ rest: 2, graphql: 1 });
  for (const r of [a, b]) raw(r).base = async () => "main";
  const start = clock.t;
  await a.budgeted().forge.base("main");
  await b.budgeted().forge.base("main");
  assert.equal(clock.t, start);
  await a.budgeted().forge.base("main");
  assert.deepEqual(sleeps, [3_600_000]);
});

test("a rate-limit reply in one run holds the other run until the real reset", async () => {
  const { clock, sleeps, a, b } = twoRuns();
  const reset = clock.t + 20 * 60_000;
  a.ghCommand = async () =>
    JSON.stringify({
      resources: { core: { remaining: 0, reset: reset / 1000 } },
    });
  a.clock.now = () => clock.t;
  const before = clock.t;
  a.clock.wait = async (ms) => void (clock.t += ms);
  let limited = false;
  raw(a).base = async () => {
    if (!limited) throw ((limited = true), new Error("HTTP 429"));
    return "main";
  };
  raw(b).base = async () => "main";
  const log = console.log;
  console.log = () => {};
  try {
    await a.budgeted().forge.base("main");
  } finally {
    console.log = log;
  }
  // A has slept out its own wait; put the clock back to see B held.
  clock.t = before;
  sleeps.length = 0;
  await b.budgeted().forge.base("main");
  assert.deepEqual(sleeps, [20 * 60_000]);
  assert.equal(clock.t, reset);
});

// Spends the runner's only budgeted call; a later sleep holds until its signal aborts, as a real wait would.
function held() {
  const { runner } = fixture({ landing: "request" });
  runner.account = new AccountBudget({
    store: new MachineStore({
      dir: mkdtempSync(join(tmpdir(), "acct-")),
      pids: { startTime: async () => "x" },
    }),
    account: "octo",
    caps: { rest: 3, graphql: 1 },
  });
  runner.clock.wait = (_ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  runner.retrying = true;
  raw(runner).base = async () => "main";
  return runner;
}
const pause = () => new Promise((r) => setTimeout(r, 20));

test("an interrupt during a budget hold leaves the job without attention", async () => {
  const runner = held();
  await runner.account!.charge({ rest: 3 });
  const job = { number: 1, status: "implementing" } as unknown as Job;
  const run = runner.attend(issue(1), job, async () => {
    await runner.budgeted().forge.base("main");
  });
  await pause();
  runner.interrupted = true;
  await run;
  assert.equal(job.attention, undefined);
});

test("a graceful stop does not cut short a delivery held on the budget", async () => {
  const runner = held();
  await runner.account!.charge({ rest: 3 });
  let settled = false;
  const call = runner
    .budgeted()
    .forge.deliver({} as never)
    .catch((e: Error) => e)
    .finally(() => (settled = true));
  await pause();
  runner.interrupted = true;
  await pause();
  assert.equal(settled, false);
  runner.cancelDelivery();
  assert.match(String(await call), /stopped while waiting/);
});

test("a call costing more than the bucket's cap fails at once", async () => {
  const { a } = twoRuns({ rest: 5, graphql: 5 });
  await assert.rejects(
    a.account!.charge({ rest: 10 }),
    /more than the rest budget/,
  );
});

test("a GraphQL-only method is charged to the GraphQL bucket", async () => {
  const { clock, sleeps, a } = twoRuns({ rest: 5, graphql: 1 });
  (a as unknown as { rawForge: { hasRequest: unknown } }).rawForge.hasRequest =
    async () => false;
  const start = clock.t;
  await a.budgeted().forge.hasRequest("x");
  assert.equal(clock.t, start);
  await a.budgeted().forge.hasRequest("x");
  assert.deepEqual(sleeps, [3_600_000]);
});

test("a quota poll still runs while a call waits on the budget", async () => {
  const { clock, a } = twoRuns({ rest: 1, graphql: 1 });
  raw(a).base = async () => "main";
  let polls = 0;
  a.scheduler.nextPollAt = () => clock.t + 60_000;
  a.scheduler.poll = async () => void polls++;
  await a.account!.charge({ rest: 1 });
  const before = a.rateLimitedMs;
  await a.budgeted().forge.base("main");
  assert.ok(polls >= 1);
  assert.equal(a.rateLimitedMs - before, 3_600_000);
});
