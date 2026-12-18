// Owns the estimate recorded when a run picks an issue: the agent's score, the analog lookup, the model with its backtest, the `estimated` line and the log line saying which one stood. Leaves each estimator to timing-score.ts, timing-analogs.ts, timing-model.ts and timing-backtest.ts, and when an issue is picked to the issue pipeline.
import type { Config } from "./config/index.ts";
import { withForgeCli } from "./gitauth.ts";
import type { Issue } from "./issues/index.ts";
import { command } from "./process.ts";
import type { Scheduler } from "./scheduler.ts";
import type { StageRunner } from "./stage/index.ts";
import type { Timing } from "./timing.ts";
import { analogEstimate } from "./timing-analogs.ts";
import {
  backtestText,
  cachedBacktest,
  chooseEstimate,
} from "./timing-backtest.ts";
import { estimate, pooledHistory } from "./timing-model.ts";
import { RUBRIC_VERSION, scoreSimilar } from "./timing-score.ts";
import { finishedIssues } from "./timing-similar.ts";

// What the estimate uses of the run.
export interface EstimateDeps {
  config: Pick<Config, "providers" | "parallelLabel">;
  // Holds the scoring model while the agent is asked; without quota for it no agent is asked.
  scheduler: Pick<Scheduler, "quotas" | "reserve">;
  stages: Pick<StageRunner, "score">;
  // Aborted on interrupt.
  stopping: AbortSignal;
}

export async function estimateIssue(
  deps: EstimateDeps,
  timing: Timing,
  issue: Issue,
  baseSha: string,
): Promise<void> {
  const provider = "codex";
  const model = "gpt-5.1-codex-mini";
  const scoring =
    deps.config.providers.includes(provider) &&
    deps.scheduler.quotas.available(provider, model)
      ? deps.scheduler.reserve(provider, model)
      : undefined;
  try {
    const result = await scoreSimilar({
      issue: issue.number,
      text: `${issue.title}\n${issue.body ?? ""}`,
      timingPath: timing.path,
      model,
      signal: scoring
        ? AbortSignal.any([scoring.signal, deps.stopping])
        : AbortSignal.abort(),
      run: (prompt, signal) =>
        deps.stages.score
          ? deps.stages.score(baseSha, provider, model, prompt, signal)
          : Promise.reject(new Error("Scoring unavailable")),
    });
    let corrected: ReturnType<typeof estimate>;
    let finished: ReturnType<typeof finishedIssues> = [];
    try {
      finished = finishedIssues(timing.path);
    } catch {
      /* History is optional. */
    }
    const pooled = pooledHistory(timing.path);
    const analog = await analogEstimate({
      issue: issue.number,
      text: `${issue.title}\n${issue.body ?? ""}`,
      timingPath: timing.path,
      finished,
      pooled,
      shortlist: result.shortlist,
      taskType: result.score?.taskType ?? "",
      run: (prompt) =>
        deps.stages.score
          ? deps.stages.score(
              baseSha,
              provider,
              model,
              prompt,
              scoring
                ? AbortSignal.any([
                    scoring.signal,
                    deps.stopping,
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
      const history = finishedIssues(timing.path);
      const pooled = pooledHistory(timing.path);
      const model = estimate(
        {
          text,
          taskType: result.score?.taskType ?? "",
          complexity: result.score?.complexity ?? 3,
          expectedLines: result.score?.expectedLines ?? 0,
          openQuestions: result.score?.openQuestions ?? 0,
          labels: issue.labels,
          provider: deps.config.providers[0] ?? "",
        },
        history,
        pooled,
        deps.config.parallelLabel,
        issue.number,
        result.score?.similar
          .slice()
          .sort((a, b) => b.score - a.score)
          .map((s) => s.issue),
      );
      const check = await cachedBacktest(
        history,
        pooled,
        deps.config.parallelLabel,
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
      timing.record("estimated", issue.number, {
        median,
        band: analog?.minutes !== undefined ? null : (corrected?.band ?? null),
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
