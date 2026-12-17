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

test("a resumed run keeps its approved plan while inputs are unchanged, and replans when they change", async () => {
  const accepted = () => [
    { number: 9, title: "t", state: "closed", key: planKey() },
  ];
  const first = setup(accepted);
  await first.runner.planFirst();
  assert.ok((first.state as State).approvedPlan?.inputs);
  let calls = 0;
  const counting = async () => {
    calls++;
    return swap;
  };
  const again = setup(accepted);
  (again.state as State).approvedPlan = (first.state as State).approvedPlan;
  (again.runner as unknown as Hooks).planner = counting;
  await again.runner.planFirst();
  assert.equal(calls, 0);
  assert.equal(again.runner.plan?.order.length, 2);
  // A relevant input changed: the planner runs again.
  const changed = setup(accepted);
  (changed.state as State).approvedPlan = (first.state as State).approvedPlan;
  (changed.runner.tracker as unknown as Record<string, unknown>).issues =
    async () => [issue(1), issue(2, ["extra"])];
  (changed.runner as unknown as Hooks).planner = counting;
  await changed.runner.planFirst();
  assert.equal(calls, 1);
});

test("an approved job held with a PR is not unresolved while its issue is open", async () => {
  const { runner, state } = setup(() => []);
  let calls = 0;
  (runner as unknown as Hooks).planner = async () => {
    calls++;
    return swap;
  };
  (state as State).jobs[2] = {
    number: 2,
    status: "approved",
    pr: "https://example/pr/2",
  } as never;
  await runner.planFirst();
  assert.equal(calls, 1);
  assert.deepEqual(runner.unresolved, []);
});

test("an approved job with a PR whose issue closed (merged by hand) is not unresolved", async () => {
  const { runner, state } = setup(() => []);
  let calls = 0;
  (runner as unknown as Hooks).planner = async () => {
    calls++;
    return swap;
  };
  (state as State).jobs[9] = {
    number: 9,
    status: "approved",
    pr: "https://example/pr/9",
  } as never;
  await runner.planFirst();
  assert.equal(calls, 1);
  assert.deepEqual(runner.unresolved, []);
});

test("unfinished work outside the queue is surfaced without planning or state changes", async () => {
  const { runner, state } = setup(() => []);
  let calls = 0;
  (runner as unknown as Hooks).planner = async () => {
    calls++;
    return swap;
  };
  (state as State).jobs[7] = { number: 7, status: "review" } as never;
  const before = JSON.stringify(state);
  await runner.planFirst();
  assert.equal(calls, 0);
  assert.deepEqual(runner.unresolved, [7]);
  assert.equal(runner.plan, undefined);
  assert.equal(JSON.stringify(state), before);
});

test("a refresh replans only when the queue changed, and a new accepted finding is planned in", async () => {
  const { runner } = setup(() => []);
  let calls = 0;
  let seen: number[] = [];
  (runner as unknown as Hooks).planner = async (input: {
    issues: { number: number }[];
  }) => {
    calls++;
    seen = input.issues.map((i) => i.number);
    return swap;
  };
  await runner.planFirst();
  await runner.planFirst();
  assert.equal(calls, 1);
  (runner.tracker as unknown as Record<string, unknown>).issues = async () => [
    issue(1),
    issue(2),
    issue(3),
  ];
  await runner.planFirst();
  assert.equal(calls, 2);
  assert.ok(seen.includes(3));
});

test("a failed tracker read during a refresh recovers the saved plan on the next one", async () => {
  const { runner } = setup(() => [
    { number: 9, title: "t", state: "closed", key: planKey() },
  ]);
  await runner.planFirst();
  assert.ok(runner.plan);
  const t = runner.tracker as unknown as Record<string, unknown>;
  const read = t.issues;
  t.issues = async () => {
    throw new Error("transient");
  };
  await runner.planFirst();
  assert.equal(runner.plan, undefined);
  t.issues = read;
  await runner.planFirst();
  assert.ok(runner.plan);
});

test("a tracker change while an issue is running does not replan until the work finishes", async () => {
  const { runner } = fixture();
  const t = runner.tracker as unknown as Record<string, unknown>;
  t.issues = async () => [issue(1)];
  let calls = 0;
  (runner as unknown as Hooks).planner = async () => {
    calls++;
    return JSON.stringify({ order: [] });
  };
  let during: number | undefined;
  const started: Record<number, number> = {};
  const stages = runner.stages as unknown as { impl: Function };
  const impl = stages.impl;
  stages.impl = async (...args: unknown[]) => {
    const n = (args[0] as { number?: number })?.number;
    if (n !== undefined) started[n] ??= calls;
    if (n === 1) t.issues = async () => [issue(1), issue(2)];
    if (n !== 1) return impl(...args);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    during ??= calls;
    return impl(...args);
  };
  await runner.run("main");
  assert.equal(during, 1);
  // #2 is planned (a second plan call) before its first stage.
  assert.equal(started[2], 2);
});

test("a fixed queue of issues finishing one by one is planned once, with no extra approval finding", async () => {
  const { runner } = setup(() => []);
  const t = runner.tracker as unknown as Record<string, unknown>;
  t.issues = async () => [issue(1), issue(2), issue(3)];
  const filed: unknown[] = [];
  t.createFinding = async (...args: unknown[]) => filed.push(args);
  let calls = 0;
  (runner as unknown as Hooks).planner = async () => {
    calls++;
    return JSON.stringify({
      order: [1, 2, 3].map((n) => ({
        issue: n,
        priority: 4 - n,
        dependencies: [],
        parallelSafe: false,
        reason: "r",
      })),
    });
  };
  await runner.run("main");
  assert.equal(calls, 1);
  assert.equal(filed.length, 1);
});

test("a tracker that reads a fixed commit sees a landed finding in the plan before it is selected", async () => {
  const { runner } = fixture();
  const t = runner.tracker as unknown as Record<string, unknown>;
  let landed = false;
  let visible = false;
  t.readFrom = () => {
    visible = landed;
  };
  t.issues = async () => (visible ? [issue(1), issue(2)] : [issue(1)]);
  let calls = 0;
  (runner as unknown as Hooks).planner = async () => {
    calls++;
    return JSON.stringify({ order: [] });
  };
  const started: Record<number, number> = {};
  const stages = runner.stages as unknown as { impl: Function };
  const impl = stages.impl;
  stages.impl = async (...args: unknown[]) => {
    const n = (args[0] as { number?: number })?.number;
    if (n !== undefined) started[n] ??= calls;
    if (n === 1) landed = true;
    return impl(...args);
  };
  await runner.run("main");
  assert.equal(started[2], 2);
});
