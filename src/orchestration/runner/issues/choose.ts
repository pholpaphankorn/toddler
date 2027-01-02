// Owns choosing what starts now, and the record of what is held back for quota. Leaves the ranking and the slots to scheduler/, reading the queue to queue.ts and starting the choice to start.ts.
import type { Issue } from "../../../domain/issues/index.ts";
import { FINDER_ISSUE } from "../../finders/index.ts";
import { fillPass, type Fill } from "../../scheduler/index.ts";
import type { IssueRun } from "./record.ts";

// What starts now. Every start holds a live reservation, so whoever chose must start at once, with no wait in between.
export interface Picks extends Pick<Fill, "starts" | "landing"> {
  // Work is ready but waits: for a slot, for quota or for the next run.
  waiting: boolean;
}

// Never awaits. It reserves as it goes; a failing ranker, or a deadline too close for a stage, releases what was taken.
export function choose(run: IssueRun, issues: Issue[]): Picks {
  const { project, control, activity, agents, store } = run;
  const pass = fillPass(agents.scheduler, issues, store.state.jobs, [
    ...activity.working,
    // A running finder holds a slot and, without the parallel-safe label, runs alone.
    ...(activity.finding ? [FINDER_ISSUE] : []),
  ]);
  run.heldByQuota = pass.heldByQuota;
  run.heldIssues = pass.waits
    .filter((wait) => wait.reason.kind === "quota")
    .map((wait) => wait.issue.number);
  syncQuotaWaits(run);
  // Between the finder's length and the stage timeout only a finder still fits: ready work waits for the next run.
  if (!control.fits(project.config.stageTimeoutMinutes)) {
    for (const { reservation } of pass.starts) reservation.release();
    return {
      starts: [],
      landing: [],
      waiting: !!(
        pass.starts.length ||
        pass.waits.length ||
        pass.landing.length
      ),
    };
  }
  return {
    starts: pass.starts,
    landing: pass.landing,
    waiting: !!pass.waits.length,
  };
}

// Opens a quota wait for each newly held issue and closes it once the issue is no longer held.
function syncQuotaWaits(run: IssueRun): void {
  const { quotaWaits, activity, agents } = run;
  const { timing } = run.project;
  if (!timing) return;
  const held = new Set(run.heldIssues);
  for (const [number, end] of quotaWaits)
    if (!held.has(number)) {
      end();
      quotaWaits.delete(number);
    }
  for (const number of held)
    if (!quotaWaits.has(number))
      quotaWaits.set(
        number,
        timing.span("wait", number, {
          kind: "quota",
          reason:
            agents.scheduler.sleepPlan(activity.busy, true)?.detail ??
            "quota hold",
        }),
      );
}
export function closeQuotaWaits({ quotaWaits }: IssueRun): void {
  for (const end of quotaWaits.values()) end();
  quotaWaits.clear();
}
