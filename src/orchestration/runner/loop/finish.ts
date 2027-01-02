// Owns the end of a run: telling the parts it ended and putting its outcome together from what each reports. Leaves what an outcome says to domain/outcome/ and why the run stopped to the loop.
import {
  runOutcome,
  type RunOutcome,
  type StopReason,
} from "../../../domain/outcome/index.ts";
import type { LoopRun } from "./record.ts";

export async function finish(
  { project, outage, backlog, issues, sleptMs }: LoopRun,
  stop: StopReason,
): Promise<void> {
  await backlog.end();
  outage.end();
  issues.end();
  project.timing?.record("run-end", undefined, { stop: stop.kind, sleptMs });
}

export function outcome(loop: LoopRun, stop: StopReason): RunOutcome {
  const { store, control, outage, landing, sleptMs, roleWaitMs } = loop;
  return runOutcome({
    stop,
    sleptMs,
    roleWaitMs,
    loops: control.loops,
    ...outage.report(),
    ...loop.workspace.report(),
    ...loop.agents.report(),
    ...loop.backlog.report(),
    ...loop.issues.report(),
    ...loop.finders.report(),
    landed: store.landedThisRun,
    jobs: Object.values(store.state.jobs),
    opensRequests: Boolean(outage.forge.request),
    uncommitted: landing.uncommitted,
  });
}
