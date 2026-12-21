// Owns turning the planning role into a Planner: the skills and input become one prompt, and the agent's answer is kept only when it is a valid plan. Leaves running the agent to the caller.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { indexSkills } from "../../infrastructure/utils/index.ts";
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

export function planPrompt(skills: string, input: PlanInput): string {
  return `You are the planning role. Order the queued issues below into a plan. Do not modify files.

${skills}

Return the plan as JSON in a <toddler-plan> block: {"order":[{"issue":number,"priority":number,"dependencies":[number],"parallelSafe":boolean,"parallelBasis":string,"reason":string}],"repairs":[]}. Give every queued issue one entry, with distinct priorities from 1. Issues the person wrote and issues found by toddler's finder roles are weighed together: urgency and unblocking decide, not who filed it.

${JSON.stringify(input)}`;
}

function extract(reply: string): string {
  const block = /<toddler-plan>\s*([\s\S]*?)\s*<\/toddler-plan>/.exec(reply);
  return block
    ? block[1]
    : reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
}

// `ask` answers a prompt with the agent's text, or undefined when no agent can run now. Any failure, or an answer that is not a valid plan for this input, gives the built-in queue order instead, so the queue never stops for planning.
export function agentPlanner(
  ask: (prompt: string) => Promise<string | undefined>,
  skills: string,
  fallback: Planner = defaultPlanner,
): Planner {
  return async (input) => {
    try {
      const reply = await ask(planPrompt(skills, input));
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
