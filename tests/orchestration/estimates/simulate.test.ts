import test from "node:test";
import assert from "node:assert/strict";
import { defaults } from "../../../src/domain/config/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import type { Reading } from "../../../src/domain/quota/reading.ts";
import {
  Scheduler,
  clock,
  localWhen,
} from "../../../src/orchestration/scheduler/index.ts";
import {
  simulateQueue,
  type Queued,
} from "../../../src/orchestration/estimates/simulate.ts";

const reading = (): Reading => ({
  observedAt: Date.now(),
  allowed: null,
  fiveHour: { remainingPercent: 90, resetsAt: Date.now() / 1000 + 1000 },
  weekly: { remainingPercent: 90, resetsAt: Date.now() / 1000 + 1000 },
  weeklyByModel: {},
});
async function setup(maxParallelIssues = 2) {
  const config = { ...defaults, maxParallelIssues };
  const quotas = new Quotas(config, async () => reading());
  await quotas.refresh();
  return new Scheduler({
    config,
    quotas,
    clock: { now: () => 1_700_000_000_000, wait: async () => {} },
  });
}
const item = (n: number, labels: string[], median = 30): Queued => ({
  issue: { number: n, title: `Issue ${n}`, labels },
  estimate: { median, band: [median * 0.7, median * 1.5] },
});
const safe = ["parallel-safe"];
const minutesOf = (s: Scheduler, ms: number) => (ms - s.clock.now()) / 60_000;

test("the same seed gives the same finish times", async () => {
  const s = await setup();
  const q = [item(1, safe), item(2, safe), item(3, [])];
  const a = simulateQueue(s, q, { seed: 7 });
  assert.deepEqual(simulateQueue(s, q, { seed: 7 }), a);
  assert.notDeepEqual(simulateQueue(s, q, { seed: 8 }).p50, a.p50);
});

test("p85 is no earlier than p50, and local time is written", async () => {
  const s = await setup();
  const r = simulateQueue(s, [item(1, safe), item(2, safe)], { seed: 1 });
  assert.ok(r.p85.ms >= r.p50.ms);
  assert.equal(r.p50.local, clock(r.p50.ms));
});

test("a lone issue finishes near its median", async () => {
  const s = await setup();
  const r = simulateQueue(s, [item(1, safe, 40)], { seed: 3 });
  assert.ok(Math.abs(minutesOf(s, r.p50.ms) - 40) < 4);
  assert.ok(minutesOf(s, r.p85.ms) > 40);
});

test("losing parallel-safe makes the queue finish later", async () => {
  const s = await setup();
  const parallel = simulateQueue(s, [item(1, safe), item(2, safe)], {
    seed: 5,
  });
  const serial = simulateQueue(s, [item(1, safe), item(2, [])], { seed: 5 });
  assert.ok(serial.p50.ms > parallel.p50.ms);
});

test("fewer slots finish later", async () => {
  const q = [item(1, safe), item(2, safe), item(3, safe)];
  const wide = simulateQueue(await setup(3), q, { seed: 5 });
  const narrow = simulateQueue(await setup(1), q, { seed: 5 });
  assert.ok(narrow.p50.ms > wide.p50.ms);
});

test("a blocked issue does not run, so the queue ends sooner", async () => {
  const s = await setup(1);
  const blocked = defaults.blockedLabels[0];
  const open = simulateQueue(s, [item(1, safe), item(2, safe)], { seed: 5 });
  const held = simulateQueue(s, [item(1, safe), item(2, [blocked])], {
    seed: 5,
  });
  assert.ok(held.p50.ms < open.p50.ms);
});

test("a blocker in tonight's queue makes the queue finish later", async () => {
  const s = await setup(2);
  const q = [item(1, safe), item(2, safe)];
  const free = simulateQueue(s, q, { seed: 5 });
  const chained = simulateQueue(s, [q[0], { ...q[1], blockedBy: [1] }], {
    seed: 5,
  });
  assert.ok(chained.p50.ms > free.p50.ms);
});

test("a far finish shows the local month and day", () => {
  const now = Date.UTC(2026, 11, 17, 12);
  const ms = now + 3 * 86_400_000;
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  assert.equal(localWhen(ms, now), `${mm}-${dd} ${clock(ms)}`);
});
