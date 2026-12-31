// Owns starting what was chosen, in the background: which goes to work and which to landing, and the slot each takes. Leaves the choice to choose.ts, the work to work.ts and landing to land.ts.
import type { Base } from "../../../adapters/tracker/index.ts";
import type { Issue } from "../../../domain/issues/index.ts";
import type { Track } from "../../finders/index.ts";
import type { Picks } from "./choose.ts";
import { land } from "./land.ts";
import type { IssueRun } from "./record.ts";
import { work } from "./work.ts";

// Approved and resumed landing jobs go to landing, others take free slots.
// True when the loop is idle: nothing started, waiting, working or landing, so a finder may start.
export function start(
  run: IssueRun,
  picks: Picks,
  base: Base,
  baseSha: string,
  track: Track,
): boolean {
  const { activity, control, store, backlog } = run;
  const toLanding = (issue: Issue) => track(land(run, issue).then(() => {}));
  for (const issue of picks.landing) toLanding(issue);
  for (const { issue, reservation } of picks.starts) {
    const endWork = activity.beginWork(issue);
    track(
      work(run, issue, base.branch, baseSha, reservation)
        .then(() => {
          // After an interrupt or fault, nothing new starts, landing included.
          if (
            !control.stopped &&
            store.state.jobs[issue.number]?.status === "approved" &&
            !backlog.finished(issue.number)
          )
            toLanding(issue);
        })
        .finally(endWork),
    );
  }
  return (
    !picks.starts.length &&
    !picks.waiting &&
    !picks.landing.length &&
    !activity.working.length &&
    !activity.landing.length
  );
}
