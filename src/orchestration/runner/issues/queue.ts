// Owns reading the queue: everything a choice needs, on the base given. Leaves which issues may start to backlog/, the format check to planning/ and the choice to choose.ts.
import type { Base } from "../../../adapters/tracker/index.ts";
import type { Issue } from "../../../domain/issues/index.ts";
import { FillReadFailed } from "../outage/index.ts";
import type { IssueRun } from "./record.ts";

// The issues that may start now, with quota read afresh.
export async function readQueue(run: IssueRun, base: Base): Promise<Issue[]> {
  const { backlog, planning, agents } = run;
  await backlog.readFrom(base);
  if (!planning.enabled)
    try {
      await planning.checkFormat(undefined);
    } catch (error) {
      if (error instanceof FillReadFailed) throw error;
      console.error(`[format] ${(error as Error).message}`);
    }
  await agents.scheduler.refresh();
  run.heldByQuota = false;
  return await planning.candidates();
}
