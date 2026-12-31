// Owns the run's place on the host: whether there is disk space to work, and freeing what earlier work left behind. Leaves the checks to disk.ts, the sweep to sweep.ts, week-old leftovers to leftovers.ts, one issue's remains to landed.ts, and being offline to outage/.
import type { Issue } from "../../../domain/issues/index.ts";
import type { Job, JobStore } from "../../../domain/jobs/index.ts";
import type { RunEnd } from "../../../domain/outcome/index.ts";
import type { Activity, Control } from "../control/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import { createDisk, type DiskInputs } from "./disk.ts";
import { cleanIgnored, cleanLanded } from "./landed.ts";
import { createLeftovers, type LeftoversInputs } from "./leftovers.ts";
import { createSweeper } from "./sweep.ts";

// Every wait answers false when it was cut short.
export interface Workspace {
  // Cleans up as the run begins: week-old leftovers go, then a sweep unless the session already did one.
  begin(swept: boolean): Promise<void>;
  // Waits until the forge answers and there is enough disk. With `poll`, quota polling carries on meanwhile.
  ready(signal?: AbortSignal, poll?: boolean): Promise<boolean>;
  // Waits for enough disk only.
  waitForDisk(): Promise<boolean>;
  // Waits a while for space to take the run's lock, before which nothing may be cleaned.
  waitForLockDisk(): Promise<boolean>;
  // Whether a failure was for want of disk space.
  isDiskFailure(error: unknown): Promise<boolean>;
  // After a disk failure: frees space and waits until ready.
  recover(error: unknown): Promise<boolean>;
  // Runs an action, and again after each disk failure the run recovered from.
  retry<T>(action: () => Promise<T>): Promise<T>;
  // Removes the worktrees and branches of work that is gone; one at a time, shared by its callers. Reads the backlog unless given it.
  sweep(issues?: Issue[]): Promise<void>;
  // Whether a sweep could not read the backlog, so another is owed.
  sweepPending(): boolean;
  // Deletes what landed issues left behind, once each.
  cleanLanded(): Promise<void>;
  // Frees the space of an issue left for a person, keeping its worktree.
  cleanIgnored(job: Job): Promise<void>;
  report(): Pick<RunEnd, "diskLow" | "leftovers">;
}

export interface WorkspaceInputs extends DiskInputs, LeftoversInputs {}

export function createWorkspace({
  project,
  control,
  activity,
  outage,
  store,
  host,
}: {
  project: Project;
  control: Control;
  activity: Activity;
  outage: Outage;
  store: JobStore;
  host?: WorkspaceInputs;
}): Workspace {
  const sweeper = createSweeper({ project, activity, outage, store });
  const leftovers = createLeftovers({ project, activity, host });
  const disk = createDisk({
    project,
    control,
    outage,
    sweeper,
    leftovers,
    host,
  });
  return {
    ...disk,
    ...sweeper,
    async begin(swept) {
      await leftovers.remove();
      if (!swept) await sweeper.sweep();
    },
    cleanLanded: () => cleanLanded(project, store),
    cleanIgnored: (job) => cleanIgnored(project, job),
    report: () => ({ ...disk.report(), ...leftovers.report() }),
  };
}
