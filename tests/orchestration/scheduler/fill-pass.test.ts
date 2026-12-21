import test from "node:test";
import assert from "node:assert/strict";
import { defaults, type Provider } from "../../../src/domain/config/index.ts";
import { fillPass } from "../../../src/orchestration/scheduler/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import type { ReadUsage, Reading } from "../../../src/domain/quota/reading.ts";
import { Scheduler } from "../../../src/orchestration/scheduler/index.ts";
import type { Job } from "../../../src/domain/jobs/index.ts";

const reading = (allowed: boolean | null = null): Reading => ({
  observedAt: Date.now(),
  allowed,
  fiveHour: { remainingPercent: 50, resetsAt: Date.now() / 1000 + 1000 },
  weekly: { remainingPercent: 50, resetsAt: Date.now() / 1000 + 1000 },
  weeklyByModel: {},
});
const issue = (number: number, labels: string[] = []) => ({
  number,
  labels,
  title: `Issue ${number}`,
});
const safe = (number: number) => issue(number, ["parallel-safe"]);
const job = (number: number, extra: Partial<Job>) =>
  ({ number, reviewRounds: 0, mergeFixRounds: 0, ...extra }) as Job;
const mergeFix = { trigger: "conflict", base: "moved" } as Job["mergeFix"];

async function setup(
  maxParallelIssues = 2,
  readings: Partial<Record<Provider, Reading>> = {},
) {
  const config = { ...defaults, maxParallelIssues };
  const read: ReadUsage = async (p) => readings[p] ?? reading();
  const quotas = new Quotas(config, read);
  await quotas.refresh();
  return new Scheduler({ config, quotas });
}

test("merge fixes, then waiting jobs, then fresh issues", async () => {
  const s = await setup(3);
  const fill = fillPass(
    s,
    [safe(3), safe(2), safe(1)],
    {
      1: job(1, { status: "review" }),
      2: job(2, { status: "implementation", mergeFix }),
    },
    [],
  );
  assert.deepEqual(
    fill.starts.map((x) => x.issue.number),
    [2, 1, 3],
  );
  assert.deepEqual(
    fill.starts.map((x) => x.role),
    ["implementation", "review", "implementation"],
  );
});

test("a merge fix takes the only free slot ahead of a fresh issue", async () => {
  const s = await setup(1);
  const fill = fillPass(
    s,
    [issue(2), issue(1)],
    { 1: job(1, { status: "implementation", mergeFix }) },
    [],
  );
  assert.deepEqual(
    fill.starts.map((x) => x.issue.number),
    [1],
  );
  assert.deepEqual(
    fill.waits.map((x) => [x.issue.number, x.reason.kind]),
    [[2, "no-slot"]],
  );
});

test("issues not ready are skipped; approved and landing jobs go to landing", async () => {
  const s = await setup(3);
  const fill = fillPass(
    s,
    [issue(1, ["blocked"]), issue(2), issue(3), issue(4, ["on-hold"])],
    {
      2: job(2, { status: "approved" }),
      3: job(3, { status: "landing" }),
      4: job(4, { status: "approved" }),
    },
    [],
  );
  assert.deepEqual(
    fill.landing.map((i) => i.number),
    [2, 3],
  );
  assert.deepEqual(fill.starts, []);
  assert.deepEqual(fill.waits, []);
});

test("running issues count against slots and parallel safety", async () => {
  const s = await setup(2);
  const full = fillPass(s, [safe(3)], {}, [safe(1), safe(2)]);
  assert.deepEqual(full.waits[0].reason, { kind: "no-slot" });
  const alone = fillPass(s, [issue(4)], {}, [safe(1)]);
  assert.deepEqual(alone.waits[0].reason, {
    kind: "not-parallel-safe",
    blockers: [safe(1)],
  });
  assert.equal(alone.heldByQuota, false);
});

test("stage labels carry review and merge fix rounds", async () => {
  const s = await setup(3);
  const fill = fillPass(
    s,
    [safe(1), safe(2), safe(3)],
    {
      1: job(1, { status: "review", reviewRounds: 2 }),
      2: job(2, { status: "implementation", mergeFix, mergeFixRounds: 1 }),
    },
    [],
  );
  assert.deepEqual(
    fill.starts.map((x) => x.stage),
    [
      "implementation (merge fix round 1)",
      "review (round 2)",
      "implementation",
    ],
  );
});

test("a stage with no provider waits for quota and the pass reports it", async () => {
  const s = await setup(2, { codex: reading(false), claude: reading(false) });
  const fill = fillPass(s, [issue(1)], {}, []);
  assert.deepEqual(fill.starts, []);
  assert.equal(fill.heldByQuota, true);
  assert.deepEqual(fill.waits[0].reason, { kind: "quota" });
});

test("picks in one pass see each other", async () => {
  const s = await setup(2);
  const fill = fillPass(s, [safe(1), safe(2)], {}, []);
  assert.equal(s.running("codex") + s.running("claude"), fill.starts.length);
  for (const { reservation } of fill.starts) reservation.release();
});

test("plan-marked unlabelled issues start together; unmarked ones wait", async () => {
  const s = await setup(3);
  s.planParallel = new Set([1, 2]);
  const fill = fillPass(s, [issue(1), issue(2), issue(3)], {}, []);
  assert.deepEqual(
    fill.starts.map((x) => x.issue.number),
    [1, 2],
  );
  assert.equal(fill.waits[0].issue.number, 3);
  for (const { reservation } of fill.starts) reservation.release();
});
