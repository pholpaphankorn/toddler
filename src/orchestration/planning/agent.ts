// Owns turning the planning role into a Planner: its instructions, the project's own when it sets them, the skills and input become one prompt, and the agent's answer is kept only when it is a valid plan. Leaves running the agent to the caller.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../domain/config/index.ts";
import {
  indexSkills,
  joinPrompts,
  projectInstructions,
  prompt,
  type Prompt,
} from "../../infrastructure/utils/index.ts";
import {
  checkPlan,
  defaultPlanner,
  type PlanInput,
  type Planner,
} from "./index.ts";

// The skill bodies without their frontmatter: the agent is read-only and has no skill folder, so its instructions travel in the prompt.
export function skillText(names: string[], index = indexSkills()): string {
  return names
    .map((name) => {
      const folder = index.get(name);
      if (!folder) throw new Error(`Unknown skill: ${name}`);
      return readFileSync(join(folder, "SKILL.md"), "utf8")
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
        .trim();
    })
    .join("\n\n");
}

// The tag of the block the plan ends with.
const PLAN_TAG = "toddler-plan";

// own is the project's own instructions (roles.planning.prompt), which take the place of the bundled ones; the skills follow either.
export function planPrompt(
  own: Prompt | undefined,
  skills: string,
  input: PlanInput,
) {
  return joinPrompts([
    own ?? prompt("planning/instructions"),
    prompt("planning/rules#skills", { skills }),
    prompt("planning/rules", {
      input: JSON.stringify(input),
      planTag: PLAN_TAG,
    }),
  ]);
}

function extract(reply: string): string {
  const block = new RegExp(
    `<${PLAN_TAG}>\\s*([\\s\\S]*?)\\s*</${PLAN_TAG}>`,
  ).exec(reply);
  return block
    ? block[1]
    : reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
}

// The planner a run uses: the planning role's skills and the project's own instructions, when it sets them.
export function rolePlanner(
  { root, config }: { root: string; config: Config },
  ask: (prompt: Prompt) => Promise<string | undefined>,
): Planner {
  return agentPlanner(ask, skillText(config.roles.planning.skills), () =>
    projectInstructions(root, config.roles.planning.prompt),
  );
}

// `ask` answers a prompt with the agent's text, or undefined when no agent can run now; `own` reads the project's own instructions for each plan. Any failure, or an answer that is not a valid plan for this input, gives the built-in queue order instead, so the queue never stops for planning.
export function agentPlanner(
  ask: (prompt: Prompt) => Promise<string | undefined>,
  skills: string,
  own: () => Promise<Prompt | undefined>,
  fallback: Planner = defaultPlanner,
): Planner {
  return async (input) => {
    try {
      const reply = await ask(planPrompt(await own(), skills, input));
      if (reply !== undefined) {
        const text = extract(reply);
        const queued = input.issues.map((i) => i.number);
        const blockers = Object.fromEntries(
          input.issues.map((i) => [i.number, i.blockers]),
        );
        if (checkPlan(text, queued, blockers)) return text;
        console.error("[planning] agent plan was not valid; using queue order");
      }
    } catch (error) {
      console.error(
        `[planning] agent failed (${(error as Error).message}); using queue order`,
      );
    }
    return fallback(input);
  };
}
