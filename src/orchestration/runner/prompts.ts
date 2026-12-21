// Owns assembling what an agent is handed beyond the stage's own call: the role prompt, the skill lines, the issue context and the merge fix note. Leaves running the agent to stage-call.ts and choosing the stage to issue.ts; the texts themselves live in prompts/.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { providerAdapters } from "../../adapters/providers/index.ts";
import type { Config, Provider, Role } from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import {
  fence,
  joinPrompts,
  projectPrompt,
  prompt,
  type Prompt,
} from "../../infrastructure/utils/index.ts";
import { REVIEW_TAG } from "../../domain/review/index.ts";
import { IMPLEMENTATION_DONE } from "../stage/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";

// Role instructions (the project's own file when it sets one), then the shared workflow rules, then the role's rules.
export async function rolePrompt(
  { root, config }: { root: string; config: Config },
  role: "implementation" | "review",
): Promise<Prompt> {
  const override = config.roles[role].prompt;
  const instructions = override
    ? projectPrompt(await readFile(join(root, override), "utf8"))
    : role === "review"
      ? prompt("review/instructions")
      : prompt("implementation/instructions");
  const workflow = joinPrompts([
    prompt("shared-rules"),
    role === "review"
      ? prompt("review/rules", { reviewTag: REVIEW_TAG })
      : prompt("implementation/rules", { doneMarker: IMPLEMENTATION_DONE }),
  ]);
  // A project's file keeps its own final newline, which already ends a line, so one more newline separates it from the workflow rules.
  return joinPrompts([instructions, workflow], override ? "\n" : "\n\n");
}
export function skillInstructions(
  { config }: { config: Config },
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
// Undefined while the comments read backs off: the caller gives its slot back until the retry is due.
export async function context(
  deps: {
    tracker: Tracker;
    guarded: <T>(key: string, call: () => Promise<T>) => Promise<T | undefined>;
  },
  issue: Issue,
  job: Job,
): Promise<Prompt | undefined> {
  const comments = await deps.guarded(`comments #${issue.number}`, () =>
    deps.tracker.comments(issue),
  );
  if (!comments) return undefined;
  return prompt("shared-issue", {
    data: JSON.stringify({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      comments,
    }),
    branch: job.branch,
    baseSha: job.baseSha,
    baseBranch: job.baseBranch,
  });
}
// What a merge fix round hands the implementer; check tails and verify output are untrusted data.
export function mergeFixNote(
  { config }: { config: Config },
  job: Job,
): Prompt | undefined {
  const fix = job.mergeFix;
  if (!fix) return undefined;
  const checks = [
    ...(fix.checks ?? []),
    ...(fix.output === undefined
      ? []
      : [{ name: config.verify, link: "", tail: fix.output }]),
  ];
  return joinPrompts(
    [
      prompt("implementation/rules#merge-fix", {
        round: job.mergeFixRounds,
        trigger: fix.trigger,
      }),
      fix.from
        ? prompt("implementation/rules#merge-fix-from", { from: fix.from })
        : undefined,
      fix.base
        ? prompt("implementation/rules#merge-fix-base", {
            base: fix.base,
            baseBranch: job.baseBranch,
            conflict:
              fix.trigger === "conflict"
                ? prompt("implementation/rules#merge-fix-conflict")
                : "",
          })
        : undefined,
      checks.length
        ? prompt("implementation/rules#merge-fix-checks", {
            checks: checks
              .map(
                ({ name, link, tail }) =>
                  `${name}${link ? ` (${link})` : ""}${tail === undefined ? "" : `\n${fence(tail)}`}`,
              )
              .join("\n\n"),
          })
        : undefined,
    ],
    " ",
  );
}
