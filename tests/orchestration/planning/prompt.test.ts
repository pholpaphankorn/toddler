import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentPlanner,
  planPrompt,
  rolePlanner,
  skillText,
} from "../../../src/orchestration/planning/agent.ts";
import type { PlanInput } from "../../../src/orchestration/planning/index.ts";
import { loadConfig } from "../../../src/domain/config/index.ts";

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
  const prompt = planPrompt(undefined, "SKILL BODY", input);
  const tag = /in a <([\w-]+)> block/.exec(prompt)?.[1];
  assert.equal(tag, "toddler-plan");
  const planner = agentPlanner(
    async () => `Thinking.\n<${tag}>${JSON.stringify(plan)}</${tag}>`,
    "SKILL BODY",
    async () => undefined,
  );
  assert.deepEqual(JSON.parse(await planner(input)), plan);
});

test("the planning prompt carries the skills and the whole input it was given", () => {
  const prompt = planPrompt(undefined, "SKILL BODY", input);
  assert.ok(prompt.startsWith("You are the planning role."));
  assert.ok(prompt.includes("SKILL BODY"));
  assert.ok(prompt.endsWith(JSON.stringify(input)));
  assert.match(prompt, /Give every queued issue one entry/);
});

// The README: roles.<role>.prompt replaces that role's instructions, for planning too; before, the run's planner never read it.
test("a project's roles.planning.prompt replaces the planning instructions, and the skills, rules and input still follow", async () => {
  const root = mkdtempSync(join(tmpdir(), "planning-role-prompt-"));
  try {
    mkdirSync(join(root, ".sandcastle/prompts"), { recursive: true });
    writeFileSync(
      join(root, ".sandcastle/prompts/planning.md"),
      "Put issues that unblock others first; keep documentation issues last.\n",
    );
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        forge: "none",
        roles: {
          planning: {
            prompt: ".sandcastle/prompts/planning.md",
            skills: ["issue-planning"],
          },
        },
      }),
    );
    let sent = "";
    const planner = rolePlanner(
      { root, config: loadConfig(root) },
      async (prompt) => {
        sent = prompt;
        return `<toddler-plan>${JSON.stringify(plan)}</toddler-plan>`;
      },
    );
    assert.deepEqual(JSON.parse(await planner(input)), plan);
    assert.ok(
      sent.startsWith(
        "Put issues that unblock others first; keep documentation issues last.\n\n",
      ),
      sent,
    );
    assert.ok(!sent.includes("You are the planning role."));
    assert.ok(sent.includes(skillText(["issue-planning"])));
    assert.match(sent, /Give every queued issue one entry/);
    assert.ok(sent.endsWith(JSON.stringify(input)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
