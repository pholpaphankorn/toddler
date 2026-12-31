// Owns one issue's pipeline through its stages up to approval, and counting a failed stage against the budget. Leaves the stage itself, landing and the run loop to stage/, landing/ and index.ts, and the estimate made when an issue is picked to estimates/estimate.ts.
import { createHash } from "node:crypto";
import type { Config, Role } from "../../domain/config/index.ts";
import type { Forge } from "../../adapters/forge/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import {
  AttentionError,
  type Job,
  type JobStore,
} from "../../domain/jobs/index.ts";
import {
  fence,
  joinPrompts,
  prompt,
  savedPrompt,
  type Prompt,
} from "../../infrastructure/utils/index.ts";
import {
  REVIEW_TAG,
  reviewReport,
  type ReviewReport,
} from "../../domain/review/index.ts";
import type { Reservation, Scheduler } from "../scheduler/index.ts";
import {
  StageCancelled,
  StageFailure,
  type StageResult,
  type StageRunner,
  type Verified,
} from "../stage/index.ts";
import { toddlerVersion, type Timing } from "../../domain/timing/index.ts";
import { estimateIssue } from "../estimates/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";
import { context, mergeFixNote, skillInstructions } from "./prompts.ts";
import type { Resumption } from "./resume.ts";
import type { StageCalls } from "./stage-call.ts";

// What one issue's pipeline uses of the run.
export interface IssueDeps {
  config: Config;
  store: JobStore;
  scheduler: Scheduler;
  stages: StageRunner;
  tracker: Tracker;
  timing?: Timing;
  // Aborted on interrupt.
  stopping: AbortSignal;
  // Issues this run has already taken up.
  retried: Set<number>;
  // What a run started from a fresh checkout found, and the record of the issues it started again.
  resumption: Resumption;
  git(args: string[]): Promise<string>;
  base(key: string, branch?: string): ReturnType<Forge["base"]>;
  lineage(issue: Issue): Promise<{ spec?: number; blockers?: number[] }>;
  rolePrompt(role: "implementation" | "review"): Promise<Prompt>;
  stage: StageCalls["run"];
  // Closes the timing record of the job's last stage.
  endStage(job: Job, outcome: string, reason?: string): void;
  // Runs the pipeline under the run's attention handling: a failure pauses the issue.
  attend(issue: Issue, job: Job, action: () => Promise<void>): Promise<void>;
  guarded<T>(key: string, call: () => Promise<T>): Promise<T | undefined>;
  waitOnline(): Promise<void>;
  // Waits for the forge and the disk; false when the wait was cut short.
  waitUntilReady(signal: AbortSignal): Promise<boolean>;
  offlineAfter(error: unknown): Promise<boolean>;
  waitForDisk(): Promise<boolean>;
  diskFailure(error: unknown): Promise<boolean>;
  recoverDisk(error: unknown): Promise<boolean>;
}

export async function workOnce(
  deps: IssueDeps,
  issue: Issue,
  baseBranch: string,
  baseRef?: string,
  first?: Reservation,
): Promise<void> {
  await deps.waitForDisk();
  if (deps.stopping.aborted) {
    first?.release();
    return;
  }
  let job = deps.store.state.jobs[issue.number];
  // Saved mid-stage by an earlier run with no pause recorded: a dead run. Its first stage here aborts what was left half-done; a paused job keeps its worktree as the agent left it.
  let resumed = !!job && !job.attention && !deps.retried.has(issue.number);
  if (!job) {
    job = {
      number: issue.number,
      branch: deps.tracker.branch(issue.number),
      baseBranch,
      baseSha: await deps.git([
        "rev-parse",
        baseRef ?? (await deps.base(`base #${issue.number}`, baseBranch)).ref,
      ]),
      status: "implementation",
      reviewRounds: 0,
      failedStages: 0,
      mergeFixRounds: 0,
    };
    deps.store.state.jobs[issue.number] = job;
    if (deps.resumption.known?.has(issue.number))
      deps.resumption.resumed?.restarted.push(issue.number);
    try {
      deps.store.save();
    } catch (error) {
      delete deps.store.state.jobs[issue.number];
      if (deps.resumption.known?.has(issue.number))
        deps.resumption.resumed?.restarted.pop();
      throw error;
    }
  }
  const lineage = await deps.lineage(issue);
  if (lineage.spec !== undefined && job.spec !== lineage.spec) {
    job.spec = lineage.spec;
    deps.store.save();
  }
  const spec =
    lineage.spec === undefined
      ? undefined
      : await deps.tracker.spec(lineage.spec).catch(() => undefined);
  deps.timing?.pick(issue.number, {
    issueHash: createHash("sha256")
      .update(`${issue.title}\0${issue.body ?? ""}`)
      .digest("hex"),
    issueText: `${issue.title}\n${issue.body ?? ""}`,
    labels: issue.labels,
    ...lineage,
    ...(spec && { specText: `${spec.title}\n${spec.body}` }),
    baseSha: job.baseSha,
    version: toddlerVersion(),
  });
  try {
    if (deps.timing) await estimateIssue(deps, deps.timing, issue, job.baseSha);
  } catch (error) {
    first?.release();
    throw error;
  }
  let held = first;
  const takeResumed = () => {
    const taken = resumed;
    resumed = false;
    return taken;
  };
  // The first stage uses fill's reservation; later ones pick their own.
  const reserve = (role: Role) => {
    const taken = held;
    held = undefined;
    return taken ?? deps.scheduler.pick(role, issue, job);
  };
  // Ends at approved; the run loop then hands the job to landing, outside the slot.
  try {
    await deps.attend(issue, job, async () => {
      const issueContext = await context(deps, issue, job);
      if (issueContext === undefined) return; // The run loop wakes when the backoff ends.
      // What the host tells the re-run of a stage that failed fixably; it lasts until a stage passes.
      let note: Prompt | undefined;
      const retry = (error: unknown) => {
        const why = (error as Error).message;
        try {
          failStage(deps, job, error);
        } catch (capped) {
          deps.endStage(job, "needs attention", why);
          throw capped;
        }
        deps.endStage(job, "failed", why);
        note = (error as StageFailure).note;
      };
      // The implementation head that last passed verify: a review that re-runs on it is not verified again.
      let verifiedSha: string | undefined;
      // Verifies a head in its own sandbox, taking its own machine session slot; it runs alongside the review of that head.
      const verify = async (sha: string): Promise<Verified> => {
        if (verifiedSha === sha || !deps.config.verify.trim())
          return { passed: true };
        const ended = deps.timing?.span("verify", job.number, { on: "review" });
        try {
          const result = await deps.stages.verify(job, sha, deps.stopping, () =>
            deps.waitUntilReady(deps.stopping),
          );
          if (
            !result.passed &&
            (await deps.diskFailure(new Error(result.output)))
          )
            throw Object.assign(
              new Error(`ENOSPC during verification: ${result.output}`),
              { code: "ENOSPC" },
            );
          ended?.({ result: result.passed ? "passed" : "failed" });
          if (result.passed) verifiedSha = sha;
          return result;
        } catch (error) {
          ended?.({ result: "error" });
          throw error;
        }
      };
      while (
        !deps.stopping.aborted &&
        (job.status === "implementation" || job.status === "review")
      ) {
        await deps.waitOnline();
        if (deps.stopping.aborted) return;
        await deps.waitForDisk();
        if (deps.stopping.aborted) return;
        await deps.scheduler.refresh();
        if (job.status === "implementation") {
          const reservation = reserve("implementation");
          if (!reservation) return;
          const provider = reservation.provider;
          try {
            const result = await deps.stage(
              job,
              provider,
              "implementation",
              joinPrompts([
                await deps.rolePrompt("implementation"),
                skillInstructions(deps, provider, "implementation", job),
                issueContext,
                job.feedback
                  ? prompt("implementation/rules#findings", {
                      findings: JSON.stringify(job.feedback),
                    })
                  : undefined,
                mergeFixNote(deps, job),
                job.implementerNote
                  ? savedPrompt(job.implementerNote)
                  : undefined,
                prompt("implementation/rules#continue"),
              ]),
              reservation,
              takeResumed(),
            );
            note = undefined;
            deps.endStage(job, "passed");
            deps.store.persist(job, {
              implementerNote: undefined,
              status: "review",
              implementer: provider,
              implementationSha: result.sha,
              // The round has used the verify output.
              ...(job.mergeFix && {
                mergeFix: { ...job.mergeFix, output: undefined },
              }),
            });
          } catch (error) {
            if (error instanceof StageCancelled || deps.stopping.aborted) {
              deps.endStage(job, "interrupted");
              return;
            }
            if (await deps.diskFailure(error)) {
              deps.endStage(job, "disk");
              await deps.recoverDisk(error);
              continue;
            }
            const note = (error as StageFailure).note;
            if (note) deps.store.persist(job, { implementerNote: note });
            if (
              deps.scheduler.modelFor("implementation", provider) !==
              reservation.model
            ) {
              deps.endStage(job, "handed over");
              continue; // Resume with the remaining provider.
            }
            if (await deps.offlineAfter(error)) {
              deps.endStage(job, "offline");
              continue; // Not the stage's fault: re-run as it was.
            }
            retry(error);
            continue; // Re-run the same stage.
          } finally {
            reservation.release();
          }
        }
        if (job.status === "review") {
          if (!(await deps.waitForDisk())) return;
          const reservation = reserve("review");
          if (!reservation) return;
          const provider = reservation.provider;
          let result: StageResult;
          let verified: Verified | undefined;
          try {
            const verifying = job.implementationSha
              ? verify(job.implementationSha)
              : undefined;
            const reviewing = (async () =>
              deps.stage(
                job,
                provider,
                "review",
                joinPrompts(
                  [
                    await deps.rolePrompt("review"),
                    skillInstructions(deps, provider, "review", job),
                    issueContext,
                    // Every commit not in the approved head or the pinned base shows, so nothing rides in on a merge.
                    job.mergeFix
                      ? prompt("review/rules#merge-fix-delta", {
                          round: job.mergeFixRounds,
                          trigger: job.mergeFix.trigger,
                          reviewed: job.reviewedSha!,
                          branch: job.branch,
                          diff: fence(
                            await deps.git([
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
                ),
                reservation,
                takeResumed(),
              ))();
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
            if (error instanceof StageCancelled || deps.stopping.aborted) {
              deps.endStage(job, "interrupted");
              return;
            }
            if (await deps.diskFailure(error)) {
              deps.endStage(job, "disk");
              await deps.recoverDisk(error);
              continue;
            }
            if (
              deps.scheduler.modelFor("review", provider) !== reservation.model
            ) {
              deps.endStage(job, "handed over");
              continue;
            }
            if (await deps.offlineAfter(error)) {
              deps.endStage(job, "offline");
              continue;
            }
            retry(error);
            continue; // Re-run the same stage.
          } finally {
            reservation.release();
          }
          // A head that cannot be verified is never approved, so a failed verify discards the verdict.
          verified ??= await verify(result.sha);
          if (!verified.passed) {
            const failure = new StageFailure(
              `Host-required verification failed: ${deps.config.verify}\n${verified.output}`,
              result.log,
              undefined,
              true,
              prompt("shared-retry-notes#verify-failed", {
                command: deps.config.verify,
                output: fence(verified.output),
              }),
            );
            retry(failure);
            note = undefined;
            deps.store.persist(job, {
              status: "implementation",
              implementerNote: failure.note,
            });
            continue;
          }
          let report: ReviewReport;
          try {
            report = reviewReport(result.stdout);
          } catch (error) {
            const message = (error as Error).message;
            retry(
              new StageFailure(
                message,
                result.log,
                undefined,
                true,
                prompt("shared-retry-notes#review-unparsed", {
                  message,
                  reviewTag: REVIEW_TAG,
                }),
              ),
            );
            continue;
          }
          // Only the implementation head that was reviewed may land.
          if (
            report.verdict === "approved" &&
            job.implementationSha &&
            result.sha !== job.implementationSha
          ) {
            retry(
              new StageFailure(
                `Reviewed head ${result.sha} is not the implementation head ${job.implementationSha}`,
                result.log,
                undefined,
                true,
                prompt("shared-retry-notes#review-head"),
              ),
            );
            continue;
          }
          note = undefined;
          if (report.verdict === "approved") {
            deps.endStage(job, "approved");
            deps.store.persist(job, {
              status: "approved",
              reviewedSha: result.sha,
              mergeFix: undefined,
              reviewer: provider,
              reviewerModel: reservation.model,
              report,
              failedStages: 0,
            });
          } else {
            deps.store.persist(job, {
              status: "implementation",
              reviewRounds: job.reviewRounds + 1,
              feedback: report.findings,
              failedStages: 0,
            });
            deps.endStage(
              job,
              job.reviewRounds >= deps.config.maxReviewRounds
                ? "needs attention"
                : "changes requested",
            );
            if (job.reviewRounds >= deps.config.maxReviewRounds)
              throw new AttentionError(
                "review-cap",
                "Review round limit reached; needs human attention",
              );
          }
        }
      }
    });
  } finally {
    held?.release();
  }
}
// Counts a plain stage failure against the budget; at the cap, and for every other kind, it is rethrown and the issue needs attention.
function failStage(
  deps: Pick<IssueDeps, "store" | "config">,
  job: Job,
  error: unknown,
): void {
  if (!(error instanceof StageFailure) || !error.plain) throw error;
  deps.store.persist(job, { failedStages: (job.failedStages ?? 0) + 1 });
  if (job.failedStages! >= deps.config.maxFailedStages) throw error;
}
