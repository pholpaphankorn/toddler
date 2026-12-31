// Owns getting ready for a pass: being online, merges done by hand, landed work cleaned up and a new plan between batches. Leaves how each is done to its part and starting work to start-work.ts.
import type { LoopRun } from "./record.ts";

// What getting ready found out for the rest of its pass.
export interface Pass {
  // When the pass began: a backoff that ends after it is still owed a retry.
  from: number;
  // A read the fill needs is waiting out its backoff, so nothing can be chosen.
  readsWait: boolean;
}

export async function getReady(loop: LoopRun): Promise<Pass> {
  const { project, control, activity, outage, workspace } = loop;
  const { backlog, landing, planning } = loop;
  await outage.waitOnline();
  const from = project.clock.now();
  // Manual-merge rechecks: a backed-off one waits for its retry beside the rest of the work.
  await landing.recheck(control.stopping);
  await workspace.cleanLanded();
  const pass = { from, readsWait: outage.fillBackingOff(from) };
  // A new plan only between batches: never while an issue is running (one only landing is not running), so work in flight is not reordered.
  if (
    mayStart(loop, pass) &&
    planning.enabled &&
    !activity.working.length &&
    !activity.finding
  ) {
    // Read the current base first (a files tracker reads a fixed commit), so landed findings are seen before they are chosen from. A failed read leaves the old view; starting work reports it.
    try {
      await backlog.readFrom(await outage.forge.base(backlog.branch));
    } catch {}
    await planning.planFirst();
  }
  return pass;
}

export const mayStart = (
  { control, failure }: LoopRun,
  { readsWait }: Pass,
): boolean => !control.stopped && !readsWait && !failure;
