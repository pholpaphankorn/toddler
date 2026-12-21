import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkPlan,
  defaultPlanner,
  parallelWork,
  planInput,
  planOnce,
} from "../../../src/orchestration/planning/index.ts";

const entry = (issue: number, more = {}) => ({
  issue,
  priority: issue,
  dependencies: [],
  parallelSafe: true,
  parallelBasis:
    "no shared state or conflict evidence with other queued issues",
  reason: "because",
  ...more,
});
const settings = { loops: ["implement-review"], stageTimeoutMinutes: 30 };

test("a valid plan keeps order, priorities, dependencies, parallel-safety and reasons", () => {
  const plan = checkPlan(
    JSON.stringify({
      order: [entry(2), entry(1, { dependencies: [2], parallelSafe: false })],
    }),
    [1, 2],
  );
  assert.deepEqual(
    plan?.order.map((e) => [e.issue, e.dependencies, e.parallelSafe]),
    [
      [2, [], true],
      [1, [2], false],
    ],
  );
});

test("invalid output gives no plan, not part of one", () => {
  const bad = [
    "not json",
    JSON.stringify({ order: [entry(1), entry(9)] }),
    JSON.stringify({ order: [entry(1), entry(1)] }),
    JSON.stringify({ order: [entry(1, { reason: " " })] }),
    JSON.stringify({ order: [entry(1, { dependencies: [1] })] }),
    JSON.stringify({ order: [entry(1, { parallelSafe: "yes" })] }),
  ];
  for (const text of bad) assert.equal(checkPlan(text, [1, 2]), undefined);
});

test("planner input carries only queue, state and settings, never credentials", () => {
  const issue = {
    number: 1,
    title: "t",
    body: null,
    labels: ["toddler"],
    token: "ghp_secret",
  };
  const input = planInput([issue], { 1: { status: "review" } }, {
    ...settings,
    token: "ghp_secret",
  } as typeof settings);
  assert.ok(!JSON.stringify(input).includes("ghp_secret"));
  assert.deepEqual(input.jobs, { 1: "review" });
});

test("planOnce returns nothing when the planner throws or answers badly", async () => {
  const input = planInput(
    [{ number: 1, title: "t", labels: [] }],
    {},
    settings,
  );
  assert.equal(
    await planOnce(async () => {
      throw new Error("down");
    }, input),
    undefined,
  );
  assert.equal(await planOnce(async () => "{}", input), undefined);
  assert.ok(
    await planOnce(async () => JSON.stringify({ order: [entry(1)] }), input),
  );
});

test("a planner that never answers yields no plan once time is up", async () => {
  const input = planInput([], {}, settings);
  assert.equal(
    await planOnce(() => new Promise(() => {}), input, 10),
    undefined,
  );
});

test("the built-in planner returns a valid plan", async () => {
  const input = planInput(
    [
      { number: 2, title: "b", body: "", labels: [] },
      { number: 1, title: "a", body: "", labels: [] },
    ] as never,
    {},
    settings,
  );
  const plan = await planOnce(defaultPlanner, input);
  assert.deepEqual(
    plan?.order.map((e) => e.issue),
    [1, 2],
  );
});

test("a plan never puts an issue before its open blocker, by priority not array order", () => {
  const blockers = { 1: [2] };
  const text = (order: [number, number][]) =>
    JSON.stringify({
      order: order.map(([n, priority]) =>
        entry(n, { priority, parallelSafe: false }),
      ),
    });
  const q = [1, 2];
  // Blocker ranked after its dependent: rejected, whatever the array order.
  assert.equal(
    checkPlan(
      text([
        [2, 2],
        [1, 1],
      ]),
      q,
      blockers,
    ),
    undefined,
  );
  assert.equal(
    checkPlan(
      text([
        [1, 1],
        [2, 2],
      ]),
      q,
      blockers,
    ),
    undefined,
  );
  // Blocker ranked first: accepted even when listed second.
  assert.ok(
    checkPlan(
      text([
        [1, 2],
        [2, 1],
      ]),
      q,
      blockers,
    ),
  );
  assert.ok(
    checkPlan(
      text([
        [2, 1],
        [1, 2],
      ]),
      q,
      blockers,
    ),
  );
  // A queued blocker missing from the plan is rejected.
  assert.equal(checkPlan(text([[1, 1]]), q, blockers), undefined);
});

test("the built-in planner puts blockers first and plans without estimates", async () => {
  const input = planInput(
    [
      { number: 1, title: "a", body: "", labels: [] },
      { number: 2, title: "b", body: "", labels: [] },
    ] as never,
    {},
    settings,
    undefined,
    { 1: [2] },
  );
  const plan = await planOnce(defaultPlanner, input);
  assert.deepEqual(
    plan?.order.map((e) => e.issue),
    [2, 1],
  );
});

test("estimate basis is kept when given", () => {
  const plan = checkPlan(
    JSON.stringify({
      order: [
        entry(1, { estimate: "~20 min (estimate)", estimateBasis: "similar" }),
      ],
    }),
    [1],
  );
  assert.equal(plan?.order[0].estimateBasis, "similar");
});

const timing = {
  estimates: [
    {
      issue: 1,
      p50Minutes: 20,
      p85Minutes: 35,
      basis: "similar" as const,
      lowConfidence: false,
      neighbours: [],
      scorer: "s",
      rubricVersion: "v",
    },
  ],
  tonight: { queued: [1], p50: null, p85: null },
};

test("the built-in planner marks estimates as estimates with their basis", async () => {
  const input = planInput(
    [
      { number: 1, title: "a", body: "", labels: [] },
      { number: 2, title: "b", body: "", labels: [] },
    ] as never,
    {},
    settings,
    timing,
  );
  const plan = await planOnce(defaultPlanner, input);
  assert.match(plan?.order[0].estimate ?? "", /~20 min \(estimate/);
  assert.equal(plan?.order[0].estimateBasis, "similar");
  assert.equal(plan?.order[1].estimate, undefined);
});

test("a blocker cycle yields no plan", async () => {
  const input = planInput(
    [
      { number: 1, title: "a", body: "", labels: [] },
      { number: 2, title: "b", body: "", labels: [] },
    ] as never,
    {},
    settings,
    undefined,
    { 1: [2], 2: [1] },
  );
  assert.equal(await planOnce(defaultPlanner, input), undefined);
});

test("a parallel-safe entry needs a basis that is not just different file names", () => {
  for (const parallelBasis of [
    undefined,
    " ",
    "they touch different files",
    "touches src/a.ts while #2 touches src/b.ts",
    "touches src/domain/config/a.ts while #2 touches src/web/b.ts",
    "edits src/api/x.ts, #2 edits src/ui/y.ts",
    "the tests live in different files",
    "they touch different files, so no conflicts",
  ]) {
    const e: Record<string, unknown> = entry(1, { parallelBasis });
    assert.equal(
      checkPlan(JSON.stringify({ order: [e] }), [1]),
      undefined,
      String(parallelBasis),
    );
  }
  assert.ok(checkPlan(JSON.stringify({ order: [entry(1)] }), [1]));
});

test("an issue is never parallel-safe beside its blocker, and the scheduler gets only eligible work", () => {
  const unsafe = JSON.stringify({
    order: [entry(1), entry(2, { priority: 2, dependencies: [1] })],
  });
  assert.equal(checkPlan(unsafe, [1, 2], { 2: [1] }), undefined);
  const ok = checkPlan(
    JSON.stringify({
      order: [
        entry(1),
        entry(2, { priority: 2, dependencies: [1], parallelSafe: false }),
        entry(3),
      ],
    }),
    [1, 2, 3],
    { 2: [1] },
  );
  assert.deepEqual(parallelWork(ok!), [1, 3]);
});

test("the default planner marks only labelled, unblocked issues parallel-safe", async () => {
  const input = planInput(
    [
      { number: 1, labels: ["parallel-safe"] },
      { number: 2, labels: ["parallel-safe"] },
      { number: 3, labels: [] },
    ].map((i) => ({ title: "", body: "", ...i }) as never),
    {},
    { ...settings, parallelLabel: "parallel-safe" },
    undefined,
    { 2: [1] },
  );
  const plan = await planOnce(defaultPlanner, input);
  assert.deepEqual(parallelWork(plan!), [1]);
  assert.ok(plan!.order[0].parallelBasis);
});
