import test from "node:test";
import assert from "node:assert/strict";
import {
  agentPlanner,
  planPrompt,
} from "../../../src/orchestration/planning/agent.ts";
import type { PlanInput } from "../../../src/orchestration/planning/index.ts";

const input: PlanInput = {
  issues: [
    {
      number: 7,
      title: "Add retry to fetch",
      body: "Retry.",
      labels: ["toddler"],
      blockers: [],
    },
    {
      number: 8,
      title: "Docs for retry",
      body: "Document it.",
      labels: ["toddler"],
      blockers: [7],
    },
  ],
  jobs: { 6: "landed" },
  settings: { loops: ["implementation", "review"], stageTimeoutMinutes: 180 },
};
const plan = {
  order: [
    {
      issue: 7,
      priority: 1,
      dependencies: [],
      parallelSafe: false,
      parallelBasis: "first",
      reason: "unblocks 8",
    },
    {
      issue: 8,
      priority: 2,
      dependencies: [7],
      parallelSafe: false,
      parallelBasis: "after 7",
      reason: "needs 7",
    },
  ],
  repairs: [],
};

// Spec 5, the planning role: the host reads the plan from the block the prompt names.
test("the planning prompt asks for the plan block the planner reads", async () => {
  const prompt = planPrompt("SKILL BODY", input);
  const tag = /in a <([\w-]+)> block/.exec(prompt)?.[1];
  assert.equal(tag, "toddler-plan");
  const planner = agentPlanner(
    async () => `Thinking.\n<${tag}>${JSON.stringify(plan)}</${tag}>`,
    "SKILL BODY",
  );
  assert.deepEqual(JSON.parse(await planner(input)), plan);
});

test("the planning prompt carries the skills and the whole input it was given", () => {
  const prompt = planPrompt("SKILL BODY", input);
  assert.ok(prompt.startsWith("You are the planning role."));
  assert.ok(prompt.includes("SKILL BODY"));
  assert.ok(prompt.endsWith(JSON.stringify(input)));
  assert.match(prompt, /Give every queued issue one entry/);
});
