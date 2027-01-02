// Owns what every stage prompt starts with: the role prompt and the skill lines. Leaves the issue's own part to issues/, running the agent to stage-call.ts and the texts themselves to prompts/.
import { providerAdapters } from "../../../adapters/providers/index.ts";
import type { Config, Provider, Role } from "../../../domain/config/index.ts";
import type { Job } from "../../../domain/jobs/index.ts";
import { REVIEW_TAG } from "../../../domain/review/index.ts";
import {
  joinPrompts,
  projectInstructions,
  prompt,
  type Prompt,
} from "../../../infrastructure/utils/index.ts";
import { IMPLEMENTATION_DONE } from "../../stage/index.ts";

// Role instructions (the project's own file when it sets one), then the shared workflow rules, then the role's rules.
export async function rolePrompt(
  { root, config }: { root: string; config: Config },
  role: "implementation" | "review",
): Promise<Prompt> {
  const instructions =
    (await projectInstructions(root, config.roles[role].prompt)) ??
    (role === "review"
      ? prompt("review/instructions")
      : prompt("implementation/instructions"));
  return joinPrompts([
    instructions,
    prompt("shared-rules"),
    role === "review"
      ? prompt("review/rules", { reviewTag: REVIEW_TAG })
      : prompt("implementation/rules", { doneMarker: IMPLEMENTATION_DONE }),
  ]);
}
// Tells the agent which skills to load, in its provider's own way.
export function skillInstructions(
  config: Config,
  provider: Provider,
  role: Role,
  job: Job,
): Prompt {
  const names = config.roles[role].skills;
  const line = providerAdapters[provider].skillLoadLine(names);
  return joinPrompts(
    [
      line,
      role === "review" && names.includes("code-review")
        ? prompt("review/rules#code-review", {
            sha: job.reviewedSha ?? job.baseSha,
          })
        : undefined,
    ],
    "\n",
  );
}
