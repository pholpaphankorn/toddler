// Owns the free-disk checks: telling a disk failure from another, waiting for space and recovering from a full disk. Leaves the gate that joins them to the online wait, the sweep and the leftovers cleanup to index.ts.
import { RankingError } from "../../domain/rankers/index.ts";
import { AttentionError } from "../../domain/jobs/index.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import type { Clock } from "../scheduler/index.ts";

export const PROBE_EVERY_MS = 5 * 60_000;

// Live views of what the disk checks use, so a collaborator replaced on the Runner (a test double) is the one used.
export interface DiskDeps {
  root: string;
  freeSpace: (root: string) => Promise<number>;
  diskFloor: number;
  clock: Clock;
  stopping: AbortController;
  interrupted: boolean;
  sweepPending: boolean;
  diskLow: boolean;
  sweep(): Promise<void>;
  removeLeftovers(): Promise<void>;
  waitPolling(ms: number, signal: AbortSignal): Promise<void>;
  waitUntilReady(): Promise<boolean>;
  /** Told once each time a gate starts waiting for space. */
  onDiskWait?(): void;
}

export async function diskFailure(
  deps: DiskDeps,
  error: unknown,
): Promise<boolean> {
  if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") return true;
  if (
    error instanceof HostError ||
    error instanceof RankingError ||
    error instanceof AttentionError
  )
    return false;
  try {
    return (await deps.freeSpace(deps.root)) < deps.diskFloor;
  } catch {
    return false;
  }
}
export async function recoverDisk(
  deps: DiskDeps,
  error: unknown,
): Promise<boolean> {
  if (
    (error as NodeJS.ErrnoException)?.code === "ENOSPC" &&
    (await deps.freeSpace(deps.root)) >= deps.diskFloor
  ) {
    await deps.sweep();
    console.log(
      `[run] waiting: low disk (${((await deps.freeSpace(deps.root)) / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} GB free)`,
    );
    await deps.clock.wait(PROBE_EVERY_MS, deps.stopping.signal);
  }
  return await deps.waitUntilReady();
}
export async function waitForLockDisk(deps: DiskDeps): Promise<boolean> {
  const free = await deps.freeSpace(deps.root);
  console.log(
    `[run] waiting: low disk (${(free / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} GB free)`,
  );
  await deps.clock.wait(PROBE_EVERY_MS, deps.stopping.signal);
  return !deps.interrupted;
}
export async function waitForDisk(
  deps: DiskDeps,
  signal: AbortSignal = deps.stopping.signal,
  poll = false,
): Promise<boolean> {
  let free = await deps.freeSpace(deps.root);
  if (free >= deps.diskFloor) return true;
  // The night cleanup gets its chance to free space before the gate decides.
  await deps.removeLeftovers();
  await deps.sweep();
  free = await deps.freeSpace(deps.root);
  if (free < deps.diskFloor) deps.onDiskWait?.();
  while (free < deps.diskFloor && !deps.interrupted && !signal.aborted) {
    deps.diskLow = true;
    console.log(
      `[run] waiting: low disk (${(free / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} GB free)`,
    );
    if (poll) await deps.waitPolling(PROBE_EVERY_MS, signal);
    else
      await deps.clock.wait(
        PROBE_EVERY_MS,
        AbortSignal.any([deps.stopping.signal, signal]),
      );
    if (!deps.interrupted && !signal.aborted) {
      if (deps.sweepPending) await deps.sweep();
      free = await deps.freeSpace(deps.root);
    }
  }
  const ok = free >= deps.diskFloor;
  if (ok) deps.diskLow = false;
  return !deps.interrupted && !signal.aborted && ok;
}
