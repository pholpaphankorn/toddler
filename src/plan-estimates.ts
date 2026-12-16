// Owns the estimates and the night forecast that `toddler plan` shows, as data and as text. Leaves making one estimate to timing-model.ts and the simulation to timing-simulate.ts.
import type { Issue } from "./issues/index.ts";
import type { Scheduler } from "./scheduler.ts";
import { chooseEstimate, type Backtest } from "./timing-backtest.ts";
import { estimate } from "./timing-model.ts";
import { RUBRIC_VERSION } from "./timing-score.ts";
import { similarIssues, type Finished } from "./timing-similar.ts";
import {
  simulateQueue,
  type Finish,
  type Queued,
  type QueueFinish,
} from "./timing-simulate.ts";

// Fixed, so the same history gives the same forecast.
const SEED = 1;

export interface IssueEstimate {
  issue: number;
  p50Minutes: number;
  p85Minutes: number;
  basis: "similar" | "ridge" | "pooled" | "median";
  lowConfidence: boolean;
  // The finished issues the estimate rests on.
  neighbours: number[];
  scorer: string;
  rubricVersion: string;
}

export interface Tonight {
  // Issues in the simulated queue.
  queued: number[];
  p50: Finish | null;
  p85: Finish | null;
}

export interface PlanTiming {
  estimates: IssueEstimate[];
  tonight: Tonight;
}

export function planTiming(args: {
  scheduler: Scheduler;
  // Open issues toddler runs, not adult ones.
  issues: Issue[];
  blockedBy: Map<number, number[]>;
  // Every open issue number, adult ones included; a blocker in it that is not queued never finishes tonight.
  open: number[];
  // Issues the runner would start now, ignoring blockers; others stay out of the queue.
  startable: Set<number>;
  finished: Finished[];
  pooled: Finished[][];
  backtest: Backtest;
  parallelLabel?: string;
  provider?: string;
}): PlanTiming {
  const { issues, finished, pooled } = args;
  const estimates: IssueEstimate[] = [];
  const queue: Queued[] = [];
  for (const issue of issues) {
    const text = `${issue.title}\n${issue.body ?? ""}`;
    // The rubric is scored by an agent at run time; the plan has none, so it reads neutral inputs.
    const chosen = chooseEstimate(
      estimate(
        {
          text,
          taskType: "",
          complexity: 3,
          expectedLines: 0,
          openQuestions: 0,
          labels: issue.labels,
          provider: args.provider ?? "",
        },
        finished,
        pooled,
        args.parallelLabel,
        issue.number,
      ),
      finished,
      args.backtest,
    );
    if (!chosen) continue;
    estimates.push({
      issue: issue.number,
      p50Minutes: Math.round(chosen.median),
      p85Minutes: Math.round(chosen.band[1]),
      basis: chosen.basis,
      lowConfidence: chosen.lowConfidence,
      neighbours:
        chosen.basis === "median"
          ? finished.map((f) => f.issue)
          : [
              ...new Set(
                similarIssues(
                  text,
                  finished,
                  issue.number,
                ).estimate?.basedOn.map((n) => n.issue),
              ),
            ],
      scorer: args.backtest.scorer,
      rubricVersion: RUBRIC_VERSION,
    });
    queue.push({
      issue,
      blockedBy: args.blockedBy.get(issue.number),
      estimate: chosen,
    });
  }
  // Drop what the runner would not start: not startable and not blocked, or waiting on an open issue that is not queued (an adult or unestimated one).
  const open = new Set(args.open);
  for (let changed = true; changed;) {
    changed = false;
    const queued = new Set(queue.map((q) => q.issue.number));
    for (let i = queue.length - 1; i >= 0; i--) {
      const { issue, blockedBy } = queue[i];
      const waiting = (blockedBy ?? []).filter((b) => open.has(b));
      if (
        (!waiting.length && !args.startable.has(issue.number)) ||
        waiting.some((b) => !queued.has(b))
      ) {
        queue.splice(i, 1);
        changed = true;
      }
    }
  }
  let finish: QueueFinish | undefined;
  if (queue.length)
    finish = simulateQueue(args.scheduler, queue, { seed: SEED });
  return {
    estimates,
    tonight: {
      queued: queue.map((q) => q.issue.number),
      p50: finish?.p50 ?? null,
      p85: finish?.p85 ?? null,
    },
  };
}

export function timingLines({ estimates, tonight }: PlanTiming): string[] {
  const out = ["Estimates"];
  if (!estimates.length) out.push("  none");
  for (const e of estimates)
    out.push(
      `  #${e.issue}: median ${e.p50Minutes} min, 85th percentile ${e.p85Minutes} min (${e.basis}${e.lowConfidence ? ", low confidence" : ""})` +
        (e.neighbours.length
          ? `; rests on ${e.neighbours.map((n) => `#${n}`).join(", ")}`
          : ""),
    );
  out.push("", "Tonight");
  if (!tonight.p50 || !tonight.p85) out.push("  nothing to forecast");
  else
    out.push(
      `  ${tonight.queued.length} issue${tonight.queued.length === 1 ? "" : "s"} queued`,
      `  finish at the median: ${tonight.p50.local}`,
      `  finish at the 85th percentile: ${tonight.p85.local}`,
    );
  return out;
}
