// Owns landing one approved issue within the run: its place among what is going on, its stop at the deadline and trying again after a full disk. Leaves the landing itself to landing/ and what a failure means for the issue to attend.ts.
import type { Issue } from "../../../domain/issues/index.ts";
import type { LandingEvent } from "../../landing/index.ts";
import { attend } from "./attend.ts";
import type { IssueRun } from "./record.ts";

// Undefined when the run was interrupted.
export async function land(run: IssueRun, issue: Issue): Promise<LandingEvent> {
  const { control, activity, workspace, landing, store } = run;
  const { clock } = run.project;
  const job = store.state.jobs[issue.number];
  const endLanding = activity.beginLanding(issue.number);
  let event: LandingEvent = "attention";
  // Past the --for deadline a landing stops waiting; its job keeps its status for the next run to resume.
  const ended = new AbortController();
  const deadlineHit = new AbortController();
  if (control.deadline !== undefined) {
    clock.wait(Math.max(0, control.deadline - clock.now()), ended.signal).then(
      () => {
        if (!ended.signal.aborted) deadlineHit.abort();
      },
      () => {},
    );
  }
  const signal = AbortSignal.any([control.stopping, deadlineHit.signal]);
  try {
    for (;;) {
      try {
        // Landing only throws; the attention handling is ours.
        await attend(run, issue, job, async () => {
          event = await landing.land(issue, signal);
        });
        break;
      } catch (error) {
        if (!(await workspace.isDiskFailure(error))) throw error;
        if (!(await workspace.recover(error))) return undefined;
      }
    }
    return event;
  } finally {
    ended.abort();
    endLanding();
  }
}
