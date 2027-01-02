import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, issue, isolatedIssues } from "../../runner-fixture.ts";
import { fakeClock } from "../../fakes.ts";
import type { Job } from "../../../src/orchestration/runner/index.ts";
import type { Command } from "../../../src/infrastructure/utils/index.ts";
import { MachineStore } from "../../../src/infrastructure/utils/index.ts";
import { AccountBudget } from "../../../src/adapters/forge/index.ts";
import { withConsole } from "../../capture-console.ts";

// Two runners over one machine folder and one account; the budget's clock is virtual and sleeping advances it.
// `polling` builds each runner's scheduler seam from that virtual clock.
function twoRuns(
  caps = { rest: 100, graphql: 100 },
  gh?: Command,
  polling?: (clock: { t: number }) => {
    nextPollAt?: () => number | undefined;
    poll?: () => Promise<void>;
  },
) {
  const dir = mkdtempSync(join(tmpdir(), "acct-"));
  const clock = { t: 5_000_000_000_000 };
  const sleeps: number[] = [];
  const make = () =>
    fixture(
      { landing: "request" },
      {
        // A hold waits through the run's own clock, which here is the budget's virtual one.
        clock: fakeClock({
          now: () => clock.t,
          wait: async (ms) => {
            sleeps.push(ms);
            clock.t += ms;
          },
        }),
        account: new AccountBudget({
          store: new MachineStore({
            dir,
            pids: { startTime: async () => "x" },
          }),
          account: "octo",
          caps,
          now: () => clock.t,
        }),
        gh,
        retrying: true,
        scheduler: polling?.(clock),
      },
    );
  const fa = make();
  const fb = make();
  return { clock, sleeps, a: fa.runner, b: fb.runner, fa, fb };
}

test("budgeted forge calls charge the account budget", async () => {
  const { clock, sleeps, a, b, fa, fb } = twoRuns({ rest: 2, graphql: 1 });
  for (const f of [fa, fb])
    f.forge.base = async () => ({ branch: "main", ref: "main" });
  const start = clock.t;
  await a.outage.forge.base("main");
  await b.outage.forge.base("main");
  assert.equal(clock.t, start);
  await a.outage.forge.base("main");
  assert.deepEqual(sleeps, [3_600_000]);
});

test("a rate-limit reply in one run holds the other run until the real reset", async () => {
  let reset = 0;
  const { clock, sleeps, a, b, fa, fb } = twoRuns(undefined, async () =>
    JSON.stringify({
      resources: { core: { remaining: 0, reset: reset / 1000 } },
    }),
  );
  reset = clock.t + 20 * 60_000;
  const before = clock.t;
  fa.clock.wait = async (ms) => void (clock.t += ms);
  let limited = false;
  fa.forge.base = async () => {
    if (!limited) throw ((limited = true), new Error("HTTP 429"));
    return { branch: "main", ref: "main" };
  };
  fb.forge.base = async () => ({ branch: "main", ref: "main" });
  await withConsole("log", () => a.outage.forge.base("main"));
  // A has slept out its own wait; put the clock back to see B held.
  clock.t = before;
  sleeps.length = 0;
  await b.outage.forge.base("main");
  assert.deepEqual(sleeps, [20 * 60_000]);
  assert.equal(clock.t, reset);
});

// Spends the runner's only budgeted call; a later sleep holds until its signal aborts, as a real wait would.
function held() {
  const made = fixture(
    { landing: "request" },
    {
      account: new AccountBudget({
        store: new MachineStore({
          dir: mkdtempSync(join(tmpdir(), "acct-")),
          pids: { startTime: async () => "x" },
        }),
        account: "octo",
        caps: { rest: 3, graphql: 1 },
      }),
      clock: fakeClock({
        wait: (_ms, signal) =>
          new Promise<void>((resolve) => {
            if (signal?.aborted) return resolve();
            signal?.addEventListener("abort", () => resolve(), { once: true });
          }),
      }),
      retrying: true,
    },
  );
  made.forge.base = async () => ({ branch: "main", ref: "main" });
  return made;
}
const pause = () => new Promise((r) => setTimeout(r, 20));

test("an interrupt during a budget hold leaves the job without attention", async () => {
  const { runner, account, interrupt } = held();
  await account!.charge({ rest: 3 });
  const job = { number: 1, status: "implementing" } as unknown as Job;
  const run = isolatedIssues(runner).attend(issue(1), job, async () => {
    await runner.outage.forge.base("main");
  });
  await pause();
  interrupt();
  await run;
  assert.equal(job.attention, undefined);
});

test("a graceful stop does not cut short a delivery held on the budget", async () => {
  const { runner, account, interrupt } = held();
  await account!.charge({ rest: 3 });
  let settled = false;
  const call = runner.outage.forge
    .deliver({} as never)
    .catch((e: Error) => e)
    .finally(() => (settled = true));
  await pause();
  interrupt();
  await pause();
  assert.equal(settled, false);
  runner.control.forceStop();
  assert.match(String(await call), /stopped while waiting/);
});

test("a call costing more than the bucket's cap fails at once", async () => {
  const { fa } = twoRuns({ rest: 5, graphql: 5 });
  await assert.rejects(
    fa.account!.charge({ rest: 10 }),
    /more than the rest budget/,
  );
});

test("a GraphQL-only method is charged to the GraphQL bucket", async () => {
  const { clock, sleeps, a, fa } = twoRuns({ rest: 5, graphql: 1 });
  fa.forge.hasRequest = async () => false;
  const start = clock.t;
  await a.outage.forge.hasRequest("x");
  assert.equal(clock.t, start);
  await a.outage.forge.hasRequest("x");
  assert.deepEqual(sleeps, [3_600_000]);
});

test("a quota poll still runs while a call waits on the budget", async () => {
  let polls = 0;
  const { a, fa } = twoRuns({ rest: 1, graphql: 1 }, undefined, (clock) => ({
    nextPollAt: () => clock.t + 60_000,
    poll: async () => void polls++,
  }));
  fa.forge.base = async () => ({ branch: "main", ref: "main" });
  await fa.account!.charge({ rest: 1 });
  const before = a.outage.report().rateLimitedMs;
  await a.outage.forge.base("main");
  assert.ok(polls >= 1);
  assert.equal(a.outage.report().rateLimitedMs - before, 3_600_000);
});
