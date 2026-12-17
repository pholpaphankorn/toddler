// End to end: planning runs before selection on realistic issue fixtures, and its outcome decides what the loop picks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { proposal, substantiveChanges } from "../../src/planning/approval.ts";
import type { State } from "../../src/jobs.ts";
import { fixture, issue } from "../runner-fixture.ts";

type Rec = Record<string, unknown>;
const body = (what: string) =>
  `## What to build\n\n${what}\n\n## Acceptance criteria\n\n- [ ] ${what} works`;
// #11 depends on #10 (open, unresolved); #10 and #12 are independent.
const issues = [
  { ...issue(10), title: "Schema", body: body("Add the schema") },
  { ...issue(11), title: "Endpoint", body: body("Add the endpoint") },
  { ...issue(12), title: "Docs", body: body("Write docs") },
];
const entry = (n: number, priority: number, dependencies: number[] = []) => ({
  issue: n,
  priority,
  dependencies,
  parallelSafe: false,
  reason: `plan for ${n}`,
});
// The planner proposes a new order: docs first, then schema, then endpoint after schema.
const proposed = {
  order: [entry(12, 1), entry(10, 2), entry(11, 3, [10])],
};

function scenario(decision: "accepted" | "rejected" | "pending") {
  const { runner, events, state } = fixture();
  const t = runner.tracker as unknown as Rec;
  const writes: unknown[] = [];
  const filed: unknown[][] = [];
  let planCalls = 0;
  t.issues = async () => issues;
  t.lineage = async (i: { number: number }) => ({
    blockers: i.number === 11 ? [10] : [],
  });
  // Learn the approval key the host will ask about, so the decision can answer it.
  let key = "";
  t.knownIssues = async () =>
    decision === "pending" || !key
      ? []
      : [
          {
            number: 99,
            title: "Approve plan",
            state: "closed",
            ...(decision === "rejected" ? { wontfix: true } : {}),
            key,
          },
        ];
  t.createFinding = async (...a: unknown[]) => {
    filed.push(a);
  };
  t.applyPlan = async (c: unknown) => {
    writes.push(c);
  };
  Object.assign(runner, {
    planner: async () => {
      planCalls++;
      events.push(["plan"]);
      return JSON.stringify(proposed);
    },
  });
  return {
    runner,
    events,
    state: state as State,
    writes,
    filed,
    calls: () => planCalls,
    setKey: (k: string) => (key = k),
  };
}
// The queue as it stands: issue order, with #11 already blocked by #10.
const queue = [10, 11, 12].map((n, i) => ({
  issue: n,
  priority: i + 1,
  dependencies: n === 11 ? [10] : [],
}));
const approvalKey = proposal(substantiveChanges(queue, proposed)).key;

test("planning runs before selection; the blocked issue is held back and independent work is identified", async () => {
  const s = scenario("accepted");
  s.setKey(approvalKey);
  await s.runner.planFirst();
  const plan = s.runner.plan;
  assert.ok(plan);
  const byIssue = new Map(plan.order.map((e) => [e.issue, e]));
  assert.deepEqual(byIssue.get(11)?.dependencies, [10]);
  assert.deepEqual(byIssue.get(12)?.dependencies, []);
  assert.deepEqual(byIssue.get(10)?.dependencies, []);
  // #11 may not precede its open blocker #10.
  assert.ok(byIssue.get(10)!.priority < byIssue.get(11)!.priority);
  const ranked = [...plan.order].sort((a, b) => a.priority - b.priority);
  assert.deepEqual(
    ranked.filter((e) => e.dependencies.length === 0).map((e) => e.issue),
    [12, 10],
  );
  // Substantive changes were written once, by the host, after approval.
  assert.equal(s.writes.length, 1);
  assert.equal(s.filed.length, 0);

  // Full run: planning precedes the first stage.
  const run = scenario("accepted");
  run.setKey(approvalKey);
  await run.runner.run("main");
  const planAt = run.events.findIndex((e) => e[0] === "plan");
  const stageAt = run.events.findIndex((e) => e[0] === "stage");
  assert.ok(planAt >= 0 && stageAt > planAt);
  assert.equal(run.calls(), 1);
});

test("without approval the plan is asked for once and nothing is written", async () => {
  const s = scenario("pending");
  await s.runner.planFirst();
  assert.equal(s.runner.plan, undefined);
  assert.equal(s.filed.length, 1);
  assert.equal(s.filed[0]?.[2], "adult");
  assert.equal(s.writes.length, 0);
});

test("a rejected plan leaves tracker priority and dependencies unchanged", async () => {
  const s = scenario("rejected");
  s.setKey(approvalKey);
  await s.runner.planFirst();
  assert.equal(s.runner.plan, undefined);
  assert.equal(s.writes.length, 0);
  assert.equal(s.filed.length, 0);
  assert.equal(s.state.approvedPlan, undefined);
});

test("a resumed run preserves the approved plan without replanning", async () => {
  const first = scenario("accepted");
  first.setKey(approvalKey);
  await first.runner.planFirst();
  const approved = first.state.approvedPlan;
  assert.ok(approved);
  const resumed = scenario("accepted");
  resumed.state.approvedPlan = approved;
  await resumed.runner.planFirst();
  assert.equal(resumed.calls(), 0);
  assert.equal(resumed.writes.length, 0);
  assert.deepEqual(resumed.runner.plan, first.runner.plan);
});
