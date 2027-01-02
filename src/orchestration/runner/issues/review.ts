// Owns the review stage of an issue: its prompt, the project's own checks alongside it, and what the verdict means for the job. Leaves reading the verdict to domain/review/, the texts to prompts/, a failed stage to turn.ts and landing to land.ts.
import type { Provider } from "../../../domain/config/index.ts";
import { AttentionError } from "../../../domain/jobs/index.ts";
import {
  REVIEW_TAG,
  reviewReport,
  type ReviewReport,
} from "../../../domain/review/index.ts";
import {
  fence,
  joinPrompts,
  prompt,
  type Prompt,
} from "../../../infrastructure/utils/index.ts";
import type { Reservation } from "../../scheduler/index.ts";
import {
  StageFailure,
  type StageResult,
  type Verified,
} from "../../stage/index.ts";
import {
  reserve,
  retryStage,
  stageFailed,
  takeResumed,
  type Turn,
} from "./turn.ts";

// False when the issue gives its slot back: no disk space or provider is free, or the run was stopped.
export async function review(
  turn: Turn,
  issueContext: Prompt,
): Promise<boolean> {
  const { run, job } = turn;
  if (!(await run.workspace.waitForDisk())) return false;
  const reservation = reserve(turn, "review");
  if (!reservation) return false;
  let result: StageResult;
  let verified: Verified | undefined;
  try {
    const verifying = job.implementationSha
      ? verify(turn, job.implementationSha)
      : undefined;
    const reviewing = askReviewer(turn, issueContext, reservation);
    // Both finish before either's outcome is used, so no verify sandbox outlives the stage.
    const [reviewed, checked] = await Promise.allSettled([
      reviewing,
      verifying,
    ]);
    if (reviewed.status === "rejected") throw reviewed.reason;
    if (checked.status === "rejected") throw checked.reason;
    result = reviewed.value;
    verified = checked.value;
  } catch (error) {
    return await stageFailed(turn, "review", reservation, error);
  } finally {
    reservation.release();
  }
  // A head that cannot be verified is never approved, so a failed verify discards the verdict.
  verified ??= await verify(turn, result.sha);
  if (!verified.passed) sendBack(turn, result, verified.output);
  else {
    const report = readReport(turn, result);
    if (report) settle(turn, result, report, reservation);
  }
  return true;
}

// Verifies a head in its own sandbox, taking its own machine session slot; it runs alongside the review of that head.
async function verify(turn: Turn, sha: string): Promise<Verified> {
  const { project, agents, control } = turn.run;
  if (turn.verifiedSha === sha || !project.config.verify.trim())
    return { passed: true };
  const ended = project.timing?.span("verify", turn.job.number, {
    on: "review",
  });
  try {
    const result = await agents.verify(turn.job, sha, control.stopping);
    ended?.({ result: result.passed ? "passed" : "failed" });
    if (result.passed) turn.verifiedSha = sha;
    return result;
  } catch (error) {
    ended?.({ result: "error" });
    throw error;
  }
}
async function askReviewer(
  turn: Turn,
  issueContext: Prompt,
  reservation: Reservation,
): Promise<StageResult> {
  return turn.run.agents.stage({
    job: turn.job,
    role: "review",
    prompt: await reviewPrompt(turn, issueContext, reservation.provider),
    reservation,
    resumed: takeResumed(turn),
  });
}
async function reviewPrompt(
  { run, job, note }: Turn,
  issueContext: Prompt,
  provider: Provider,
): Promise<Prompt> {
  return joinPrompts(
    [
      await run.agents.instructions("review", provider, job),
      issueContext,
      // Every commit not in the approved head or the pinned base shows, so nothing rides in on a merge.
      job.mergeFix
        ? prompt("review/rules#merge-fix-delta", {
            round: job.mergeFixRounds,
            trigger: job.mergeFix.trigger,
            reviewed: job.reviewedSha!,
            branch: job.branch,
            diff: fence(
              await run.project.git([
                "log",
                "-p",
                "--remerge-diff",
                `${job.reviewedSha}..${job.branch}`,
                ...[job.mergeFix.base, job.mergeFix.from]
                  .filter(Boolean)
                  .map((sha) => `^${sha}`),
              ]),
            ),
          })
        : undefined,
      note,
    ],
    "\n\n",
    "\n",
  );
}

// The project's checks failed on the head: the implementer gets their output.
function sendBack(turn: Turn, result: StageResult, output: string): void {
  const { config } = turn.run.project;
  const failure = new StageFailure(
    `Host-required verification failed: ${config.verify}\n${output}`,
    result.log,
    undefined,
    true,
    prompt("shared-retry-notes#verify-failed", {
      command: config.verify,
      output: fence(output),
    }),
  );
  retryStage(turn, failure);
  turn.note = undefined;
  turn.run.store.persist(turn.job, {
    status: "implementation",
    implementerNote: failure.note,
  });
}
// The reviewer's report; undefined when it cannot count, so the review runs again.
function readReport(
  turn: Turn,
  { stdout, sha, log }: StageResult,
): ReviewReport | undefined {
  const again = (message: string, note: Prompt) =>
    retryStage(turn, new StageFailure(message, log, undefined, true, note));
  let report: ReviewReport;
  try {
    report = reviewReport(stdout);
  } catch (error) {
    const message = (error as Error).message;
    again(
      message,
      prompt("shared-retry-notes#review-unparsed", {
        message,
        reviewTag: REVIEW_TAG,
      }),
    );
    return undefined;
  }
  // Only the implementation head that was reviewed may land.
  const { implementationSha } = turn.job;
  if (
    report.verdict === "approved" &&
    implementationSha &&
    sha !== implementationSha
  ) {
    again(
      `Reviewed head ${sha} is not the implementation head ${implementationSha}`,
      prompt("shared-retry-notes#review-head"),
    );
    return undefined;
  }
  return report;
}
// Approved, the job may land; otherwise another round starts, up to the cap.
function settle(
  turn: Turn,
  { sha }: StageResult,
  report: ReviewReport,
  { provider, model }: Reservation,
): void {
  const { job } = turn;
  const { project, agents, store } = turn.run;
  turn.note = undefined;
  if (report.verdict === "approved") {
    agents.endStage(job, "approved");
    store.persist(job, {
      status: "approved",
      reviewedSha: sha,
      mergeFix: undefined,
      reviewer: provider,
      reviewerModel: model,
      report,
      failedStages: 0,
    });
    return;
  }
  store.persist(job, {
    status: "implementation",
    reviewRounds: job.reviewRounds + 1,
    feedback: report.findings,
    failedStages: 0,
  });
  const capped = job.reviewRounds >= project.config.maxReviewRounds;
  agents.endStage(job, capped ? "needs attention" : "changes requested");
  if (capped)
    throw new AttentionError(
      "review-cap",
      "Review round limit reached; needs human attention",
    );
}
