// Owns starting work in a pass: whether any may start, filling the free slots (issues first, then a finder) and keeping the work in the run's sight. Leaves choosing and starting issues to issues/, which finder is due to finders/ and what a failed read means to outage/.
import { fillReserveMinutes, type Track } from "../../finders/index.ts";
import { FillReadFailed } from "../outage/index.ts";
import { mayStart, type Pass } from "./get-ready.ts";
import type { LoopParts, LoopRun } from "./record.ts";

// How the pass's attempt to start work went.
export interface Started {
  // A read found the run offline or rate limited; the wait is over, so the pass begins again.
  startOver: boolean;
  // The count of ended work when the attempt began.
  endedBefore: number;
}

export async function startWork(loop: LoopRun, pass: Pass): Promise<Started> {
  const { project, control, activity, outage, backlog } = loop;
  const endedBefore = activity.ended;
  // Slots are filled only while the shortest session this run could start still fits before the deadline.
  const fits =
    control.loops.length > 0 &&
    control.fits(
      fillReserveMinutes(control.loops, project.config.stageTimeoutMinutes),
    );
  if (mayStart(loop, pass) && fits)
    try {
      await fill(loop, backlog.branch, tracked(loop));
    } catch (error) {
      if (!(error instanceof FillReadFailed)) throw error;
      if ((await outage.readFailed(error)) === "start-over")
        return { startOver: true, endedBefore };
    }
  return { startOver: false, endedBefore };
}

// Keeps background work in the run's sight: its failure is noted, never thrown, and it is forgotten once it ends.
const tracked =
  (loop: LoopRun): Track =>
  (promise) => {
    const kept = promise
      .catch((error) => {
        loop.failure ??= { error };
      })
      .finally(() => loop.inflight.delete(kept));
    loop.inflight.add(kept);
  };

// Fills the free slots, on a base read once: the issues first, then a finder only when they are idle and no work ended meanwhile.
export async function fill(
  parts: LoopParts,
  baseBranch: string,
  track: Track,
): Promise<void> {
  const { project, control, activity, outage, workspace } = parts;
  const { agents, issues, finders } = parts;
  const takesIssues = control.loops.includes("implement-review");
  if (!takesIssues && activity.finding) return;
  const endedBefore = activity.ended;
  if (!(await workspace.ready(control.stopping, true))) return;
  const base = await outage.read("fill base", () =>
    outage.forge.base(baseBranch),
  );
  const baseSha = await project.git(["rev-parse", base.ref]);
  if (takesIssues) {
    if (!(await issues.fill(base, baseSha, track))) return;
  } else await agents.scheduler.refresh();
  // Work that ended during the reads can have written an issue this pass did not see: no finder starts on that stale view, and the run loop reads again (spec 23).
  if (activity.ended !== endedBefore) return;
  await finders.startDue(base.branch, baseSha, track);
}
