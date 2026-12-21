import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MachineStore } from "../../../src/infrastructure/utils/index.ts";
import { AccountBudget, type Live } from "../../../src/adapters/forge/index.ts";

const HOUR = 3_600_000;

// Several runs (budgets over one folder) against one fake clock; sleeping advances it.
function setup(caps = { rest: 5, graphql: 3 }, live?: () => Promise<Live>) {
  const dir = mkdtempSync(join(tmpdir(), "budget-"));
  const clock = { t: 1_000_000 };
  const run = () =>
    new AccountBudget({
      store: new MachineStore({ dir, pids: { startTime: async () => "x" } }),
      account: "octo",
      caps,
      live,
      now: () => clock.t,
      sleep: async (ms) => void (clock.t += ms),
    });
  return { clock, run };
}

test("two runs together never exceed a bucket's cap in an hour", async () => {
  const { clock, run } = setup();
  const [a, b] = [run(), run()];
  const start = clock.t;
  const stamps: number[] = [];
  for (let i = 0; i < 6; i++) {
    await (i % 2 ? a : b).charge({ rest: 1 });
    stamps.push(clock.t);
  }
  assert.equal(stamps.filter((t) => t < start + HOUR).length, 5);
  assert.equal(stamps[5], start + HOUR);
});

test("a burst across an hour boundary stays within the cap over any rolling hour", async () => {
  const { clock, run } = setup();
  const [a, b] = [run(), run()];
  const stamps: number[] = [];
  await a.charge({ rest: 1 });
  stamps.push(clock.t);
  clock.t += HOUR - 60_000;
  for (let i = 0; i < 9; i++) {
    await (i % 2 ? a : b).charge({ rest: 1 });
    stamps.push(clock.t);
  }
  for (const t of stamps)
    assert.ok(stamps.filter((u) => u >= t && u < t + HOUR).length <= 5);
});

test("a single run gets the same cap", async () => {
  const { clock, run } = setup();
  const only = run();
  const start = clock.t;
  for (let i = 0; i < 5; i++) await only.charge({ rest: 1 });
  assert.equal(clock.t, start);
  await only.charge({ rest: 1 });
  assert.equal(clock.t, start + HOUR);
});

test("REST and GraphQL are charged to their own buckets", async () => {
  const { clock, run } = setup();
  const r = run();
  const start = clock.t;
  for (let i = 0; i < 5; i++) await r.charge({ rest: 1 });
  for (let i = 0; i < 3; i++) await r.charge({ graphql: 1 });
  assert.equal(clock.t, start);
  await r.charge({ graphql: 1 });
  assert.equal(clock.t, start + HOUR);
});

test("a rate-limit reply from one run holds the other run", async () => {
  const { clock, run } = setup();
  const [a, b] = [run(), run()];
  const until = clock.t + 600_000;
  await a.cooldown(until);
  await b.charge({ rest: 1 });
  assert.equal(clock.t, until);
});

test("a live count lower than the local count holds the calls", async () => {
  let reads = 0;
  const { clock, run } = setup(undefined, async () => {
    reads++;
    return {
      rest: { remaining: 1, reset: clock.t + 120_000 },
      graphql: { remaining: 100, reset: clock.t + HOUR },
    };
  });
  const [a, b] = [run(), run()];
  const start = clock.t;
  await a.charge({ rest: 1 });
  assert.equal(clock.t, start);
  await b.charge({ rest: 1 });
  assert.equal(clock.t, start + 120_000);
  assert.equal(reads, 1, "read once per interval");
});

test("stopping the run ends a pending charge", async () => {
  const dir = mkdtempSync(join(tmpdir(), "budget-"));
  const lines: string[] = [];
  const b = new AccountBudget({
    store: new MachineStore({ dir, pids: { startTime: async () => "x" } }),
    account: "octo",
    caps: { rest: 1, graphql: 1 },
    log: (l) => lines.push(l),
  });
  await b.charge({ rest: 1 });
  const stop = new AbortController();
  const pending = b.charge({ rest: 1 }, stop.signal);
  setTimeout(() => stop.abort(), 20);
  assert.equal(await pending, false);
  assert.equal(lines.length, 1);
});
