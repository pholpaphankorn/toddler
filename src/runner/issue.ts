// Owns one issue's pipeline through its stages up to approval, and counting a failed stage against the budget. Leaves the stage itself, landing and the run loop to stage/, landing/ and index.ts.
import { createHash } from "node:crypto";
import type { Role } from "../config/index.ts";
import type { Issue } from "../issues/index.ts";
import { AttentionError, type Job } from "../jobs.ts";
import { fence } from "../logtail.ts";
import { reviewReport, type ReviewReport } from "../review/index.ts";
import type { Reservation } from "../scheduler.ts";
import { StageFailure } from "../stage/index.ts";
import { toddlerVersion } from "../timing.ts";
import { RUBRIC_VERSION, scoreSimilar } from "../timing-score.ts";
import { estimate, pooledHistory } from "../timing-model.ts";
import { finishedIssues } from "../timing-similar.ts";
import { analogEstimate } from "../timing-analogs.ts";
import { command } from "../process.ts";
import { withForgeCli } from "../gitauth.ts";
import {
  cachedBacktest,
  backtestText,
  chooseEstimate,
  modelScorer,
} from "../timing-backtest.ts";
import type { Runner } from "./index.ts";

export class StageCancelled extends Error {}
export async function workOnce(
  runner: Runner,
  issue: Issue,
  baseBranch: string,
  baseRef?: string,
  first?: Reservation,
): Promise<void> {
  await runner.waitForDisk();
  if (runner.interrupted) {
    first?.release();
    return;
  }
  let job = runner.state.jobs[issue.number];
  // Saved mid-stage by an earlier run with no pause recorded: a dead run. Its first stage here aborts what was left half-done; a paused job keeps its worktree as the agent left it.
  let resumed = !!job && !job.attention && !runner.retried.has(issue.number);
  if (!job) {
    job = {
      number: issue.number,
      branch: runner.branch(issue.number),
      baseBranch,
      baseSha: await runner.git([
        "rev-parse",
        baseRef ?? (await runner.base(`base #${issue.number}`, baseBranch)).ref,
      ]),
      status: "implementation",
      reviewRounds: 0,
      failedStages: 0,
      mergeFixRounds: 0,
    };
    runner.state.jobs[issue.number] = job;
    if (runner.resumeKnown?.has(issue.number))
      runner.resumed?.restarted.push(issue.number);
    try {
      runner.store.save();
    } catch (error) {
      delete runner.state.jobs[issue.number];
      if (runner.resumeKnown?.has(issue.number))
        runner.resumed?.restarted.pop();
      throw error;
    }
  }
  const lineage = await runner.lineage(issue);
  if (lineage.spec !== undefined && job.spec !== lineage.spec) {
    job.spec = lineage.spec;
    runner.store.save();
  }
  const spec =
    lineage.spec === undefined
      ? undefined
      : await runner.tracker.spec(lineage.spec).catch(() => undefined);
  runner.timing?.pick(issue.number, {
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
    if (runner.timing) {
      const provider = "codex";
      const model = "gpt-5.1-codex-mini";
      const scoring =
        runner.config.providers.includes(provider) &&
        runner.scheduler.quotas.available(provider, model)
          ? runner.scheduler.reserve(provider, model)
          : undefined;
      try {
        const result = await scoreSimilar({
          issue: issue.number,
          text: `${issue.title}\n${issue.body ?? ""}`,
          timingPath: runner.timing.path,
          model,
          signal: scoring
            ? AbortSignal.any([scoring.signal, runner.stopping.signal])
            : AbortSignal.abort(),
          run: (prompt, signal) =>
            runner.stages.score
              ? runner.stages.score(
                  job.baseSha,
                  provider,
                  model,
                  prompt,
                  signal,
                )
              : Promise.reject(new Error("Scoring unavailable")),
        });
        let corrected: ReturnType<typeof estimate>;
        let finished: ReturnType<typeof finishedIssues> = [];
        try {
          finished = finishedIssues(runner.timing.path);
        } catch {
          /* History is optional. */
        }
        const pooled = pooledHistory(runner.timing.path);
        const analog = await analogEstimate({
          issue: issue.number,
          text: `${issue.title}\n${issue.body ?? ""}`,
          timingPath: runner.timing.path,
          finished,
          pooled,
          shortlist: result.shortlist,
          taskType: result.score?.taskType ?? "",
          run: (prompt) =>
            runner.stages.score
              ? runner.stages.score(
                  job.baseSha,
                  provider,
                  model,
                  prompt,
                  scoring
                    ? AbortSignal.any([
                        scoring.signal,
                        runner.stopping.signal,
                        AbortSignal.timeout(300_000),
                      ])
                    : AbortSignal.abort(),
                )
              : Promise.reject(new Error("Lookup unavailable")),
          github: async (url) => {
            const match = url.match(
              /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/,
            )!;
            return JSON.parse(
              await withForgeCli(command, "github")("gh", [
                "api",
                `repos/${match[1]}/${match[2]}/pulls/${match[3]}`,
              ]),
            );
          },
        });
        try {
          const text = `${issue.title}\n${issue.body ?? ""}`;
          const history = finishedIssues(runner.timing.path);
          const pooled = pooledHistory(runner.timing.path);
          const model = estimate(
            {
              text,
              taskType: result.score?.taskType ?? "",
              complexity: result.score?.complexity ?? 3,
              expectedLines: result.score?.expectedLines ?? 0,
              openQuestions: result.score?.openQuestions ?? 0,
              labels: issue.labels,
              provider: runner.config.providers[0] ?? "",
            },
            history,
            pooled,
            runner.config.parallelLabel,
            issue.number,
            result.score?.similar
              .slice()
              .sort((a, b) => b.score - a.score)
              .map((s) => s.issue),
          );
          const check = await cachedBacktest(
            history,
            pooled,
            runner.config.parallelLabel,
          );
          console.log(`[issue #${issue.number}] ${backtestText(check)}`);
          corrected = chooseEstimate(model, history, check);
        } catch {
          /* The model is optional; the similar estimate still stands. */
        }
        // Analogs give a median only; the model gives a band.
        const median =
          analog?.minutes ?? corrected?.median ?? result.estimate?.minutes;
        if (median !== undefined)
          runner.timing.record("estimated", issue.number, {
            median,
            band:
              analog?.minutes !== undefined ? null : (corrected?.band ?? null),
            basis:
              analog?.minutes !== undefined
                ? "analogs"
                : (corrected?.basis ?? result.basis),
            scorer: model,
            rubricVersion: RUBRIC_VERSION,
          });
        console.log(
          `[issue #${issue.number}] estimate: ${analog?.minutes !== undefined ? `${Math.round(analog.minutes)} minutes (analogs)\n${analog.analogs.map((a) => `${a.url}: ${a.why}; ${a.files} files, +${a.added}/-${a.removed}; open to merge: ${a.hours.toFixed(1)} hours (note only)`).join("\n")}` : corrected ? `${Math.round(corrected.median)} minutes (${Math.round(corrected.band[0])}-${Math.round(corrected.band[1])}, ${corrected.basis}${corrected.lowConfidence ? ", low confidence" : ""})` : result.estimate ? `${Math.round(result.estimate.minutes)} minutes` : "unavailable"} (${result.basis})`,
        );
      } finally {
        scoring?.release();
      }
    }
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
    return taken ?? runner.scheduler.pick(role, issue, job);
  };
  // Ends at approved; the run loop then hands the job to landing, outside the slot.
  try {
    await runner.attend(issue, job, async () => {
      const context = await runner.context(issue, job);
      if (context === undefined) return; // The run loop wakes when the backoff ends.
      // What the host tells the re-run of a stage that failed fixably; it lasts until a stage passes.
      let note = "";
      const noted = () => (note ? `\n${note}\n` : "");
      const retry = (error: unknown) => {
        const why = (error as Error).message;
        try {
          runner.failStage(job, error);
        } catch (capped) {
          runner.endStage(job, "needs attention", why);
          throw capped;
        }
        runner.endStage(job, "failed", why);
        note = (error as StageFailure).note ?? "";
      };
      while (
        !runner.interrupted &&
        (job.status === "implementation" || job.status === "review")
      ) {
        await runner.waitOnline();
        if (runner.interrupted) return;
        await runner.waitForDisk();
        if (runner.interrupted) return;
        await runner.scheduler.refresh();
        if (job.status === "implementation") {
          const reservation = reserve("implementation");
          if (!reservation) return;
          const provider = reservation.provider;
          const prompt = await runner.prompt("implementation");
          try {
            const result = await runner.stage(
              job,
              provider,
              "implementation",
              prompt +
                runner.skillInstructions(provider, "implementation", job) +
                context +
                (job.feedback
                  ? `\nResolve these review findings:\n${JSON.stringify(job.feedback)}\n`
                  : "") +
                runner.mergeFixNote(job) +
                (job.implementerNote ? `\n${job.implementerNote}\n` : "") +
                "\nContinue any existing changes on this branch; do not discard prior progress.",
              reservation,
              takeResumed(),
            );
            note = "";
            runner.endStage(job, "passed");
            runner.persist(job, {
              implementerNote: undefined,
              status: "review",
              implementer: provider,
              implementationSha: result.sha,
              verification: result.verification,
              // The round has used the verify output.
              ...(job.mergeFix && {
                mergeFix: { ...job.mergeFix, output: undefined },
              }),
            });
          } catch (error) {
            if (error instanceof StageCancelled || runner.interrupted) {
              runner.endStage(job, "interrupted");
              return;
            }
            if (await runner.diskFailure(error)) {
              runner.endStage(job, "disk");
              await runner.recoverDisk(error);
              continue;
            }
            const note = (error as StageFailure).note;
            if (note) runner.persist(job, { implementerNote: note });
            if (
              runner.scheduler.modelFor("implementation", provider) !==
              reservation.model
            ) {
              runner.endStage(job, "handed over");
              continue; // Resume with the remaining provider.
            }
            if (await runner.offlineAfter(error)) {
              runner.endStage(job, "offline");
              continue; // Not the stage's fault: re-run as it was.
            }
            retry(error);
            continue; // Re-run the same stage.
          } finally {
            reservation.release();
          }
        }
        if (job.status === "review") {
          if (!(await runner.waitForDisk())) return;
          const reservation = reserve("review");
          if (!reservation) return;
          const provider = reservation.provider;
          const prompt = await runner.prompt("review");
          let result;
          try {
            result = await runner.stage(
              job,
              provider,
              "review",
              prompt +
                runner.skillInstructions(provider, "review", job) +
                context +
                // Every commit not in the approved head or the pinned base shows, so nothing rides in on a merge.
                (job.mergeFix
                  ? `\nMerge fix round ${job.mergeFixRounds} (trigger: ${job.mergeFix.trigger}): the complete diff was approved at ${job.reviewedSha}; review only this delta to ${job.branch}, merges shown as remerge diffs:\n${fence(await runner.git(["log", "-p", "--remerge-diff", `${job.reviewedSha}..${job.branch}`, ...[job.mergeFix.base, job.mergeFix.from].filter(Boolean).map((sha) => `^${sha}`)]))}\n`
                  : "") +
                noted(),
              reservation,
              takeResumed(),
            );
          } catch (error) {
            if (error instanceof StageCancelled || runner.interrupted) {
              runner.endStage(job, "interrupted");
              return;
            }
            if (await runner.diskFailure(error)) {
              runner.endStage(job, "disk");
              await runner.recoverDisk(error);
              continue;
            }
            if (
              runner.scheduler.modelFor("review", provider) !==
              reservation.model
            ) {
              runner.endStage(job, "handed over");
              continue;
            }
            if (await runner.offlineAfter(error)) {
              runner.endStage(job, "offline");
              continue;
            }
            const failure = error as StageFailure;
            if (failure.reviewStdout !== undefined) {
              // Verify failed after review: no verdict, so it counts a stage failure and goes back to the implementer.
              try {
                runner.failStage(job, error);
              } catch (capped) {
                runner.endStage(job, "needs attention", failure.message);
                throw capped;
              }
              runner.endStage(job, "failed", failure.message);
              let findings: string[] | undefined;
              try {
                findings = reviewReport(failure.reviewStdout).findings;
              } catch {}
              runner.persist(job, {
                status: "implementation",
                feedback: findings?.length ? findings : undefined,
                implementerNote: failure.note,
              });
              continue;
            }
            retry(error);
            continue; // Re-run the same stage.
          } finally {
            reservation.release();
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
                `Your last review report could not be parsed: ${message}. End your reply with exactly one <sandcastle-review>{"verdict":"approved"|"changes_requested","findings":[strings],"summary":string,"validation":string}</sandcastle-review> block; approved has no findings, changes_requested has at least one.`,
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
                "Do not commit; report findings only.",
              ),
            );
            continue;
          }
          note = "";
          if (report.verdict === "approved") {
            runner.endStage(job, "approved");
            runner.persist(job, {
              status: "approved",
              reviewedSha: result.sha,
              mergeFix: undefined,
              reviewer: provider,
              reviewerModel: reservation.model,
              report,
              failedStages: 0,
              verification: result.verification,
            });
          } else {
            runner.persist(job, {
              status: "implementation",
              reviewRounds: job.reviewRounds + 1,
              feedback: report.findings,
              failedStages: 0,
            });
            runner.endStage(
              job,
              job.reviewRounds >= runner.config.maxReviewRounds
                ? "needs attention"
                : "changes requested",
            );
            if (job.reviewRounds >= runner.config.maxReviewRounds)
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
export function failStage(runner: Runner, job: Job, error: unknown): void {
  if (!(error instanceof StageFailure) || !error.plain) throw error;
  runner.persist(job, { failedStages: (job.failedStages ?? 0) + 1 });
  if (job.failedStages! >= runner.config.maxFailedStages) throw error;
}
