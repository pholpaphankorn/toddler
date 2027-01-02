// Owns one issue's turn in a slot: what its stages carry from one to the next, the reservation each runs under and what a failed stage leads to. Leaves the order of the stages to work.ts and what each asks its agent to implement.ts and review.ts.
import type { Issue } from "../../../domain/issues/index.ts";
import type { Job } from "../../../domain/jobs/index.ts";
import type { Prompt } from "../../../infrastructure/utils/index.ts";
import type { Reservation } from "../../scheduler/index.ts";
import { StageCancelled, StageFailure } from "../../stage/index.ts";
import type { IssueRun } from "./record.ts";

export type IssueRole = "implementation" | "review";

export interface Turn {
  readonly run: IssueRun;
  readonly issue: Issue;
  readonly job: Job;
  // The reservation the issue was chosen with, until its first stage takes it.
  first?: Reservation;
  // A dead run left the job mid-stage: the first stage aborts what was left half-done.
  resumed: boolean;
  // What the host tells the re-run of a stage that failed fixably; it lasts until a stage passes.
  note?: Prompt;
  // The implementation head that last passed verify: a review that re-runs on it is not verified again.
  verifiedSha?: string;
}

// The first stage uses the reservation it was chosen with; later ones pick their own.
export function reserve(turn: Turn, role: IssueRole): Reservation | undefined {
  const taken = turn.first;
  turn.first = undefined;
  return taken ?? turn.run.agents.scheduler.pick(role, turn.issue, turn.job);
}
export function takeResumed(turn: Turn): boolean {
  const taken = turn.resumed;
  turn.resumed = false;
  return taken;
}

// A stage threw. True to go on with the issue's stages, false when the run was stopped; at the failure cap it throws.
export async function stageFailed(
  turn: Turn,
  role: IssueRole,
  { provider, model }: Reservation,
  error: unknown,
): Promise<boolean> {
  const { job } = turn;
  const { control, outage, workspace, agents, store } = turn.run;
  if (error instanceof StageCancelled || control.stopped) {
    agents.endStage(job, "interrupted");
    return false;
  }
  if (await workspace.isDiskFailure(error)) {
    agents.endStage(job, "disk");
    await workspace.recover(error);
    return true;
  }
  // The implementer's note is kept on the job, so it outlives this turn.
  const note = (error as StageFailure).note;
  if (role === "implementation" && note)
    store.persist(job, { implementerNote: note });
  if (agents.scheduler.modelFor(role, provider) !== model) {
    agents.endStage(job, "handed over"); // Resume with the remaining provider.
    return true;
  }
  if (await outage.offlineAfter(error)) {
    agents.endStage(job, "offline"); // Not the stage's fault: re-run as it was.
    return true;
  }
  retryStage(turn, error);
  return true;
}
// Counts a plain stage failure against the budget, so the same stage runs again with what the host tells it;
// at the cap, and for every other kind, it is rethrown and the issue needs attention.
export function retryStage(turn: Turn, error: unknown): void {
  const { run, job } = turn;
  const why = (error as Error).message;
  try {
    if (!(error instanceof StageFailure) || !error.plain) throw error;
    run.store.persist(job, { failedStages: (job.failedStages ?? 0) + 1 });
    if (job.failedStages! >= run.project.config.maxFailedStages) throw error;
  } catch (capped) {
    run.agents.endStage(job, "needs attention", why);
    throw capped;
  }
  run.agents.endStage(job, "failed", why);
  turn.note = error.note;
}
