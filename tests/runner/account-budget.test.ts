import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "../runner-fixture.ts";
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
      sleep: async (ms) => {
        sleeps.push(ms);
        clock.t += ms;
      },
    });
    runner.retrying = true;
    return runner;
  };
  return { clock, sleeps, a: make(), b: make() };
}

// The runner's own forge sits behind the budget view; the test double goes on the raw forge.
const raw = (runner: object) =>
  (runner as unknown as { rawForge: { hasRequest: unknown } }).rawForge;

test("budgeted forge calls charge the account budget", async () => {
  const { clock, sleeps, a, b } = twoRuns({ rest: 2, graphql: 1 });
  for (const r of [a, b]) raw(r).hasRequest = async () => false;
  const start = clock.t;
  await a.budgeted().forge.hasRequest("x");
  await b.budgeted().forge.hasRequest("x");
  assert.equal(clock.t, start);
  await a.budgeted().forge.hasRequest("x");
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
  raw(a).hasRequest = async () => {
    if (!limited) throw ((limited = true), new Error("HTTP 429"));
    return false;
  };
  raw(b).hasRequest = async () => false;
  const log = console.log;
  console.log = () => {};
  try {
    await a.budgeted().forge.hasRequest("x");
  } finally {
    console.log = log;
  }
  // A has slept out its own wait; put the clock back to see B held.
  clock.t = before;
  sleeps.length = 0;
  await b.budgeted().forge.hasRequest("y");
  assert.deepEqual(sleeps, [20 * 60_000]);
  assert.equal(clock.t, reset);
});

test("a call costing more than the bucket's cap fails at once", async () => {
  const { a } = twoRuns({ rest: 5, graphql: 5 });
  await assert.rejects(
    a.account!.charge({ rest: 10 }),
    /more than the rest budget/,
  );
});
