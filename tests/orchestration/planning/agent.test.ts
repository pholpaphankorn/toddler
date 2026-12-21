// Intent: toddler runs its planning agent, and a bad or missing agent answer never stops the queue (spec 5 follow-up).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  agentPlanner,
  planInput,
  planOnce,
  skillText,
} from "../../../src/orchestration/planning/index.ts";
import { issue } from "../../runner-fixture.ts";

const input = planInput(
  [issue(10), issue(11)].map((i) => ({ ...i, body: "## What to build\nx" })),
  {},
  { loops: ["implement-review"], stageTimeoutMinutes: 30 },
);
const entry = (n: number, priority: number) => ({
  issue: n,
  priority,
  dependencies: [],
  parallelSafe: false,
  reason: `plan ${n}`,
});

test("the agent's valid plan is the plan, and the prompt carries the skill and the issues", async () => {
  let prompt = "";
  const planner = agentPlanner(
    async (p) => {
      prompt = p;
      return `thinking...\n<toddler-plan>${JSON.stringify({ order: [entry(11, 1), entry(10, 2)] })}</toddler-plan>`;
    },
    skillText(["issue-planning"]),
    async () => undefined,
  );
  const plan = await planOnce(planner, input);
  assert.deepEqual(
    plan?.order.map((e) => e.issue),
    [11, 10],
  );
  assert.match(
    prompt,
    /Order a queue|Give every queued issue exactly one plan entry/,
  );
  assert.match(prompt, /"number":11/);
});

test("an invalid agent plan falls back to queue order", async () => {
  const planner = agentPlanner(
    async () => '{"order":[{"issue":99}]}',
    "",
    async () => undefined,
  );
  const plan = await planOnce(planner, input);
  assert.deepEqual(
    plan?.order.map((e) => e.issue),
    [10, 11],
  );
});

test("a failed or unavailable agent falls back to queue order", async () => {
  for (const ask of [
    async () => undefined,
    async (): Promise<string> => {
      throw new Error("quota");
    },
  ]) {
    const plan = await planOnce(
      agentPlanner(ask, "", async () => undefined),
      input,
    );
    assert.deepEqual(
      plan?.order.map((e) => e.issue),
      [10, 11],
    );
  }
});
