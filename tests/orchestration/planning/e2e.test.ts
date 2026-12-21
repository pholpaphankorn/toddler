// End to end: planning runs before selection on realistic issue fixtures, and its outcome decides what the loop picks.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  proposal,
  substantiveChanges,
} from "../../../src/orchestration/planning/approval.ts";
import type { PlanInput } from "../../../src/orchestration/planning/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";
import { fixture, issue } from "../../runner-fixture.ts";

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
// #11 is blocked by open #10, so it is not startable and not planned; the planner puts independent docs before schema.
const proposed = {
  order: [entry(12, 1), entry(10, 2)],
};

function scenario(
  decision: "accepted" | "rejected" | "pending",
  // Tracker priorities; pass a previous run's map to resume against what it wrote.
  priority = new Map<number, number>(),
  // false: the tracker does not report priority back (the case the saved plan exists for).
  readBack = true,
) {
  let planCalls = 0;
  const inputs: PlanInput[] = [];
  const { runner, events, state, tracker, fakeStage } = fixture(
    { landing: "request" },
    {
      // Estimates are evidence for the planner; they must reach it.
      planTiming: (async () => ({
        estimates: [10, 11, 12].map((issue) => ({
          issue,
          p50Minutes: 10 * (issue - 9),
          p85Minutes: 20 * (issue - 9),
          basis: "median",
          lowConfidence: false,
          neighbours: [],
          scorer: "fake",
          rubricVersion: "1",
        })),
        tonight: { queued: [10, 11, 12], p50: null, p85: null },
      })) as never,
      planner: (async (input: PlanInput) => {
        inputs.push(input);
        planCalls++;
        events.push(["plan"]);
        return JSON.stringify(proposed);
      }) as never,
    },
  );
  const t = tracker as unknown as Rec;
  const writes: unknown[] = [];
  const filed: unknown[][] = [];
  // The fake tracker keeps priorities: issues() follows them, and writePlan rewrites them.
  t.issues = async () =>
    issues
      .map((i) => ({
        ...i,
        priority: readBack ? priority.get(i.number) : undefined,
      }))
      .sort(
        (a, b) =>
          (a.priority ?? a.number) - (b.priority ?? b.number) ||
          a.number - b.number,
      );
  // #11 stays blocked until its blocker #10 has landed.
  t.blocked = async (i: { number: number }, done?: (n: number) => boolean) =>
    i.number === 11 && !done?.(10);
  // Issues in the order the loop implemented them.
  const implemented: number[] = [];
  const impl = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
    if (role === "implementation") implemented.push(job.number);
    return impl(job, provider, role, prompt);
  };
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
  t.writeFinding = async (...a: unknown[]) => {
    filed.push(a);
    return { number: filed.length, landed: "applied" };
  };
  t.writePlan = async (c: { issue: number; priority?: number }[]) => {
    writes.push(c);
    for (const w of c)
      if (w.priority !== undefined) priority.set(w.issue, w.priority);
    return "applied";
  };
  return {
    runner,
    events,
    state: state as State,
    writes,
    filed,
    implemented,
    calls: () => planCalls,
    inputs,
    priority,
    setKey: (k: string) => (key = k),
  };
}
// The queue as it stands: #11 is blocked by open #10, so only #10 and #12 are startable.
const queue = [10, 12].map((n, i) => ({
  issue: n,
  priority: i + 1,
  dependencies: [],
}));
const approvalKey = proposal(substantiveChanges(queue, proposed)).key;

test("planning runs before selection; the blocked issue is held back and independent work is identified", async () => {
  const s = scenario("accepted");
  s.setKey(approvalKey);
  await s.runner.planning.planFirst();
  const plan = s.runner.planning.plan;
  assert.ok(plan);
  const byIssue = new Map(plan.order.map((e) => [e.issue, e]));
  assert.deepEqual(byIssue.get(12)?.dependencies, []);
  assert.deepEqual(byIssue.get(10)?.dependencies, []);
  const ranked = [...plan.order].sort((a, b) => a.priority - b.priority);
  assert.deepEqual(
    ranked.filter((e) => e.dependencies.length === 0).map((e) => e.issue),
    [12, 10],
  );
  // The planner was given the tracker's issues, estimates and blocker lineage.
  const input = s.inputs[0];
  assert.ok(input);
  const sent = new Map(input.issues.map((i) => [i.number, i]));
  // #11 is held back by open #10, so the planner never sees it as startable.
  assert.deepEqual([...sent.keys()].sort(), [10, 12]);
  assert.deepEqual(sent.get(10)?.blockers, []);
  const est = new Map(input.estimates?.estimates.map((e) => [e.issue, e]));
  for (const n of [10, 11, 12]) {
    assert.equal(est.get(n)?.p50Minutes, 10 * (n - 9));
    assert.equal(est.get(n)?.p85Minutes, 20 * (n - 9));
  }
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
  // Planning ran again only once #11 became eligible.
  assert.equal(run.calls(), 2);
  // The approved order reaches the loop: independent #12 is implemented first, and
  // #11 never starts before its blocker #10 has been implemented.
  assert.equal(run.implemented[0], 12);
  assert.deepEqual(run.implemented, [12, 10, 11]);
});

test("without approval the plan is asked for once and nothing is written", async () => {
  const s = scenario("pending");
  await s.runner.planning.planFirst();
  assert.equal(s.runner.planning.plan, undefined);
  assert.equal(s.filed.length, 1);
  assert.equal(s.filed[0]?.[2], "adult");
  assert.equal(s.writes.length, 0);
});

test("a rejected plan leaves tracker priority and dependencies unchanged", async () => {
  const s = scenario("rejected");
  s.setKey(approvalKey);
  await s.runner.planning.planFirst();
  assert.equal(s.runner.planning.plan, undefined);
  assert.equal(s.writes.length, 0);
  assert.equal(s.filed.length, 0);
  assert.equal(s.state.approvedPlan, undefined);
});

test("a resumed run keeps the approved plan, asks for no new approval and writes nothing", async () => {
  const first = scenario("accepted");
  first.setKey(approvalKey);
  await first.runner.planning.planFirst();
  const approved = first.state.approvedPlan;
  assert.ok(approved);
  assert.equal(first.writes.length, 1);
  // Resume against the tracker the first run wrote to: #12 now sorts before #10.
  const resume = (saved: boolean, readBack: boolean) => {
    const r = scenario("accepted", new Map(first.priority), readBack);
    r.setKey(approvalKey);
    if (saved) r.state.approvedPlan = structuredClone(approved);
    return r;
  };
  // Resumed against the tracker the first run wrote to: #12 now sorts before #10, so the inputs
  // changed and the planner is asked again; the saved plan still stands, with no approval or write.
  const resumed = resume(true, true);
  await resumed.runner.planning.planFirst();
  assert.equal(resumed.calls(), 1);
  assert.equal(resumed.writes.length, 0);
  assert.equal(resumed.filed.length, 0);
  // A tracker that reports no priority leaves the queue unlike the plan. Only the saved plan
  // keeps the run from planning and writing the approved changes again.
  const kept = resume(true, false);
  await kept.runner.planning.planFirst();
  assert.equal(kept.calls(), 0);
  assert.equal(kept.writes.length, 0);
  assert.equal(kept.filed.length, 0);
  const lost = resume(false, false);
  await lost.runner.planning.planFirst();
  assert.equal(lost.calls(), 1);
  assert.equal(lost.writes.length, 1);
  assert.deepEqual(resumed.runner.planning.plan, first.runner.planning.plan);
});
