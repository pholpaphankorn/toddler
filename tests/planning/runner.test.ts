import assert from "node:assert/strict";
import { test } from "node:test";
import { proposal, substantiveChanges } from "../../src/planning/approval.ts";
import type { State } from "../../src/jobs.ts";
import { fixture, issue } from "../runner-fixture.ts";

type Hooks = { planner: unknown; loops: readonly string[] };

test("planning runs once, before the first selection, with this run's loops", async () => {
  const { runner, events } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let loops: readonly string[] | undefined;
  (runner as unknown as Hooks).loops = ["implement-review"];
  (runner as unknown as Hooks).planner = async (input: {
    settings: { loops: readonly string[] };
  }) => {
    loops = input.settings.loops;
    events.push(["plan"]);
    return JSON.stringify({ order: [] });
  };
  await runner.run("main");
  assert.deepEqual(loops, ["implement-review"]);
  assert.equal(events.filter((e) => e[0] === "plan").length, 1);
  const plan = events.findIndex((e) => e[0] === "plan");
  const stage = events.findIndex((e) => e[0] === "stage");
  assert.ok(plan >= 0 && stage > plan);
});

test("the planner input carries the estimates from planTiming", async () => {
  const { runner } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  const timing = {
    estimates: [{ issue: 1, p50Minutes: 5, basis: "median" }],
    tonight: { queued: [1], p50: null, p85: null },
  };
  let seen: unknown;
  Object.assign(runner, {
    planTiming: async () => timing,
    planner: async (input: { estimates?: unknown }) => {
      seen = input.estimates;
      return JSON.stringify({ order: [] });
    },
  });
  await runner.run("main");
  assert.deepEqual(seen, timing);
});

test("a throwing or invalid planner leaves selection unchanged", async () => {
  for (const planner of [
    async () => {
      throw new Error("boom");
    },
    async () => "not json",
  ]) {
    const { runner, events } = fixture();
    runner.tracker.issues = async () => [issue(1)];
    (runner as unknown as Hooks).planner = planner;
    await runner.run("main");
    assert.equal(runner.plan, undefined);
    assert.ok(events.some((e) => e[0] === "stage"));
  }
});

const swap = JSON.stringify({
  order: [1, 2].map((n) => ({
    issue: n,
    priority: 3 - n,
    dependencies: [],
    parallelSafe: false,
    reason: "r",
  })),
});
const setup = (known: () => unknown[]) => {
  const { runner, state } = fixture();
  const filed: unknown[][] = [];
  const t = runner.tracker as unknown as Record<string, unknown>;
  const ok = (n: number) => ({
    ...issue(n, ["toddler"]),
    body: "## What to build\n\nx\n\n## Acceptance criteria\n\n- [ ] y",
  });
  t.issues = async () => [ok(1), ok(2)];
  t.knownIssues = async () => known();
  t.createFinding = async (...args: unknown[]) => filed.push(args);
  (runner as unknown as Hooks).planner = async () => swap;
  return { runner, state, filed };
};
const planKey = () =>
  proposal(["#1: priority 1 -> 2", "#2: priority 2 -> 1"]).key;

test("a plan with priority changes is not used while pending, and is asked about once", async () => {
  const pending = setup(() => [
    { number: 9, title: "t", state: "open", key: planKey() },
  ]);
  await pending.runner.planFirst();
  assert.equal(pending.runner.plan, undefined);
  assert.equal(pending.filed.length, 0);
  const first = setup(() => []);
  await first.runner.planFirst();
  assert.equal(first.runner.plan, undefined);
  assert.equal(first.filed.length, 1);
  assert.equal(first.filed[0]?.[2], "adult");
});

test("a rejected plan leaves the queue as it is", async () => {
  const { runner, state, filed } = setup(() => [
    { number: 9, title: "t", state: "closed", wontfix: true, key: planKey() },
  ]);
  await runner.planFirst();
  assert.equal(runner.plan, undefined);
  assert.equal((state as State).approvedPlan, undefined);
  assert.equal(filed.length, 0);
});

test("an accepted plan is used and recorded", async () => {
  const { runner, state, filed } = setup(() => [
    { number: 9, title: "t", state: "closed", key: planKey() },
  ]);
  await runner.planFirst();
  assert.equal(runner.plan?.order.length, 2);
  assert.equal((state as State).approvedPlan?.key, planKey());
  assert.equal(filed.length, 0);
});

test("an accepted plan is applied by the host; a failed apply leaves it unrecorded", async () => {
  const accepted = () => [
    { number: 9, title: "t", state: "closed", key: planKey() },
  ];
  const ok = setup(accepted);
  const got: unknown[] = [];
  (ok.runner.tracker as unknown as Record<string, unknown>).applyPlan = async (
    changes: unknown,
  ) => {
    got.push(changes);
  };
  await ok.runner.planFirst();
  assert.equal(got.length, 1);
  assert.deepEqual(got[0], [
    { issue: 1, priority: 2 },
    { issue: 2, priority: 1 },
  ]);
  assert.ok((ok.state as State).approvedPlan);
  const bad = setup(accepted);
  (bad.runner.tracker as unknown as Record<string, unknown>).applyPlan =
    async () => {
      throw new Error("no");
    };
  await bad.runner.planFirst();
  assert.equal(bad.runner.plan, undefined);
  assert.equal((bad.state as State).approvedPlan, undefined);
});

test("an accepted plan that only grants parallel-safety is recorded without a tracker write", async () => {
  const plan = {
    order: [
      {
        issue: 1,
        priority: 1,
        dependencies: [],
        parallelSafe: true,
        parallelBasis: "no shared state or contract with the others",
        reason: "r",
      },
    ],
  };
  const { runner, state } = fixture();
  const t = runner.tracker as unknown as Record<string, unknown>;
  const current = [{ issue: 1, priority: 1, dependencies: [] }];
  const key = proposal(substantiveChanges(current, plan)).key;
  let writes = 0;
  t.issues = async () => [issue(1)];
  t.knownIssues = async () => [{ number: 9, title: "t", state: "closed", key }];
  t.lineage = async () => ({ blockers: [] });
  t.writePlan = async () => {
    writes++;
  };
  t.applyPlan = async () => {
    writes++;
  };
  (runner as unknown as Hooks).planner = async () => JSON.stringify(plan);
  await runner.planFirst();
  assert.equal(writes, 0);
  assert.ok((state as State).approvedPlan);
  assert.equal(runner.plan?.order[0]?.parallelSafe, true);
});

test("an applied plan with a dependency change stays approved on the next run", async () => {
  const entry = (n: number, priority: number, dependencies: number[]) => ({
    issue: n,
    priority,
    dependencies,
    parallelSafe: false,
    reason: "r",
  });
  const plan = { order: [entry(1, 2, [2]), entry(2, 1, [])] };
  const { runner, state } = fixture();
  const filed: unknown[][] = [];
  const t = runner.tracker as unknown as Record<string, unknown>;
  const key = proposal(
    substantiveChanges(
      [
        { issue: 1, priority: 1, dependencies: [] },
        { issue: 2, priority: 2, dependencies: [] },
      ],
      plan,
    ),
  ).key;
  let blockers: number[] = [];
  t.issues = async () => [issue(1), issue(2)];
  t.knownIssues = async () => [{ number: 9, title: "t", state: "closed", key }];
  t.createFinding = async (...args: unknown[]) => filed.push(args);
  t.lineage = async (i: { number: number }) => ({
    blockers: i.number === 1 ? blockers : [],
  });
  t.applyPlan = async () => {
    blockers = [2];
  };
  (runner as unknown as Hooks).planner = async () => JSON.stringify(plan);
  await runner.planFirst();
  assert.ok((state as State).approvedPlan);
  await runner.planFirst();
  assert.equal(runner.plan?.order.length, 2);
  assert.equal(filed.length, 0);
});

test("renumbering that keeps the order is not a substantive change", () => {
  const entry = (issue: number, priority: number) => ({
    issue,
    priority,
    dependencies: [],
    parallelSafe: false,
    reason: "r",
  });
  const now = [1, 2, 3].map((n) => ({
    issue: n,
    priority: n,
    dependencies: [],
  }));
  assert.deepEqual(
    substantiveChanges(now, {
      order: [entry(1, 10), entry(2, 20), entry(3, 30)],
    }),
    [],
  );
});
