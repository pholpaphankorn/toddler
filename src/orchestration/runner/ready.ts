// Owns the gate before work starts, online and with enough disk, and running an action again after a full disk. Leaves the disk checks to disk.ts and the offline wait to outage.ts.
import {
  diskFailure,
  waitForDisk,
  waitOneProbe,
  type DiskDeps,
} from "./disk.ts";
import type { Outage } from "./outage.ts";
import { interrupted } from "./stop.ts";

export interface ReadyDeps extends DiskDeps {
  outage: Pick<Outage, "waitPolling" | "waitOnline" | "offline">;
}

// Waits for the forge and the disk; false when the wait was cut short.
export async function waitUntilReady(
  deps: ReadyDeps,
  signal: AbortSignal = deps.stop.stopping.signal,
  poll = false,
): Promise<boolean> {
  do {
    await deps.outage.waitOnline();
    if (deps.outage.offline && interrupted(deps.stop)) return false;
    if (!(await waitForDisk(deps, signal, poll))) return false;
  } while (deps.outage.offline);
  return true;
}
// After a disk failure: sweeps and waits for space; false when the run was stopped first.
export async function recoverDisk(
  deps: ReadyDeps,
  error: unknown,
): Promise<boolean> {
  if (
    (error as NodeJS.ErrnoException)?.code === "ENOSPC" &&
    (await deps.freeSpace(deps.root)) >= deps.diskFloor
  ) {
    await deps.sweep();
    await waitOneProbe(deps);
  }
  return await waitUntilReady(deps);
}
// Runs an action, and again after each disk failure the run recovered from.
export async function retryDisk<T>(
  deps: ReadyDeps,
  action: () => Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (!(await diskFailure(deps, error))) throw error;
      if (!(await recoverDisk(deps, error))) throw error;
    }
  }
}
