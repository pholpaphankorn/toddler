// Owns the implementation stage of an issue: its prompt and what its result means for the job. Leaves the issue's own text and the merge fix note to prompts.ts, a failed stage to turn.ts and the review to review.ts.
import {
  joinPrompts,
  prompt,
  savedPrompt,
  type Prompt,
} from "../../../infrastructure/utils/index.ts";
import { mergeFixNote } from "./prompts.ts";
import { reserve, stageFailed, takeResumed, type Turn } from "./turn.ts";

// False when the issue gives its slot back: no provider is free, or the run was stopped.
export async function implement(
  turn: Turn,
  issueContext: Prompt,
): Promise<boolean> {
  const { run, job } = turn;
  const { agents, store } = run;
  const reservation = reserve(turn, "implementation");
  if (!reservation) return false;
  const { provider } = reservation;
  try {
    const result = await agents.stage({
      job,
      role: "implementation",
      prompt: joinPrompts([
        await agents.instructions("implementation", provider, job),
        issueContext,
        job.feedback
          ? prompt("implementation/rules#findings", {
              findings: JSON.stringify(job.feedback),
            })
          : undefined,
        mergeFixNote(run.project.config, job),
        job.implementerNote ? savedPrompt(job.implementerNote) : undefined,
        prompt("implementation/rules#continue"),
      ]),
      reservation,
      resumed: takeResumed(turn),
    });
    turn.note = undefined;
    agents.endStage(job, "passed");
    store.persist(job, {
      implementerNote: undefined,
      status: "review",
      implementer: provider,
      implementationSha: result.sha,
      // The round has used the verify output.
      ...(job.mergeFix && {
        mergeFix: { ...job.mergeFix, output: undefined },
      }),
    });
    return true;
  } catch (error) {
    return await stageFailed(turn, "implementation", reservation, error);
  } finally {
    reservation.release();
  }
}
