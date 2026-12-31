// Owns what a failure of an issue's work or landing means: whether the issue pauses for a person, is picked up again later or ends the run, and clearing an earlier pause when it is tried again. Leaves the work to work.ts, landing to land.ts and backoff to outage/.
import { classifyForgeError } from "../../../adapters/forge/index.ts";
import type { Issue } from "../../../domain/issues/index.ts";
import { AttentionError, type Job } from "../../../domain/jobs/index.ts";
import { attentionSummary } from "../../../domain/outcome/index.ts";
import { RankingError } from "../../../domain/rankers/index.ts";
import { HostError } from "../../../infrastructure/utils/index.ts";
import { StageFailure } from "../../stage/index.ts";
import { BudgetStopped } from "../outage/index.ts";
import type { IssueRun } from "./record.ts";

// Retrying clears an earlier attention; a failure sets it and the run goes on.
export async function attend(
  run: IssueRun,
  issue: Issue,
  job: Job,
  action: () => Promise<void>,
): Promise<void> {
  const { control, outage, workspace, agents, store, retried } = run;
  try {
    // The budget resets when a run first takes the job up, not each time quota lets work() start again.
    const freshRun = !retried.has(issue.number);
    retried.add(issue.number);
    if (job.attention || (freshRun && job.failedStages)) {
      const changes: Partial<Job> = {
        attention: undefined,
        ...((freshRun || job.attention) && { failedStages: 0 }),
      };
      if (job.attention?.reason === "review-cap") changes.reviewRounds = 0;
      if (job.attention?.reason === "merge-fix-cap") changes.mergeFixRounds = 0;
      store.persist(job, changes);
    }
    await action();
  } catch (error) {
    // An interrupt ended a wait on the shared budget: the job is not at fault and stays as it was.
    if (error instanceof BudgetStopped && control.stopped) {
      agents.endStage(job, "interrupted");
      return;
    }
    if (
      !(error instanceof AttentionError) &&
      (await workspace.isDiskFailure(error))
    ) {
      agents.endStage(job, "disk");
      throw error;
    }
    if (error instanceof RankingError) {
      agents.endStage(job, "needs attention", String((error as Error).message));
      control.stop();
      agents.scheduler.stop();
      throw error;
    }
    // A network failure that escaped a stage: pause the run, keep the status, and fill picks the job up once back online.
    if (
      !(error instanceof AttentionError) &&
      (await outage.offlineAfter(error))
    ) {
      agents.endStage(job, "offline");
      return;
    }
    agents.endStage(job, "needs attention", String((error as Error).message));
    // An expired forge login blocks everything: it ends the run at once.
    if (
      !(error instanceof AttentionError) &&
      !(error instanceof StageFailure) &&
      !(error instanceof HostError)
    ) {
      if (classifyForgeError(error) === "auth")
        await outage.failed(`#${issue.number}`, error);
    }
    // Only host faults end the run; anything else (stage, forge, tracker) pauses this issue.
    if (error instanceof HostError) throw error;
    const message = String((error as Error).message);
    const log = (error as StageFailure).log;
    await workspace.retry(async () =>
      store.persist(job, {
        attention: {
          reason:
            error instanceof AttentionError ? error.reason : "stage-failed",
          // Keep the end: failures (e.g. a verify logTail, up to 16 KB) end with the actual error.
          detail: message.slice(-20_000),
          ...(log && { log }),
          at: new Date().toISOString(),
        },
      }),
    );
    console.error(
      `[issue #${issue.number}] needs attention (${job.attention!.reason}): ${attentionSummary(job.attention!.detail, job.attention!.log)}`,
    );
    run.onAttention?.();
    await workspace.cleanIgnored(job);
  }
}
