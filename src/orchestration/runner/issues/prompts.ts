// Owns what an agent is handed about its issue: the issue with its comments, and the merge fix note. Leaves the role's instructions and skills to agents/ and the rest of each stage's prompt to implement.ts and review.ts; the texts themselves live in prompts/.
import type { Config } from "../../../domain/config/index.ts";
import type { Issue } from "../../../domain/issues/index.ts";
import type { Job } from "../../../domain/jobs/index.ts";
import {
  fence,
  joinPrompts,
  prompt,
  type Prompt,
} from "../../../infrastructure/utils/index.ts";
import type { Outage } from "../outage/index.ts";

// Undefined while the comments read backs off: the caller gives its slot back until the retry is due.
export async function context(
  outage: Outage,
  issue: Issue,
  job: Job,
): Promise<Prompt | undefined> {
  const comments = await outage.guarded(`comments #${issue.number}`, () =>
    outage.tracker.comments(issue),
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
export function mergeFixNote(config: Config, job: Job): Prompt | undefined {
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
