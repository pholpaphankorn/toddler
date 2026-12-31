// Owns the free-disk checks: telling a disk failure from another and waiting for space, and whether work is held for it now. Leaves joining them to the online wait and recovering from a full disk to ready.ts, and freeing space to sweep.ts.
import { RankingError } from "../../domain/rankers/index.ts";
import { AttentionError } from "../../domain/jobs/index.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import type { Clock } from "../scheduler/index.ts";
import type { Outage } from "./outage.ts";
import { interrupted, type Stop } from "./stop.ts";
import type { Cleanup } from "./sweep.ts";

export const PROBE_EVERY_MS = 5 * 60_000;

export interface Disk {
  // True while the gate holds new stages for low disk.
  low: boolean;
}
export const createDisk = (): Disk => ({ low: false });

export interface DiskDeps {
  root: string;
  freeSpace: (root: string) => Promise<number>;
  // Free bytes below which no new stage starts.
  diskFloor: number;
  clock: Clock;
  stop: Stop;
  disk: Disk;
  cleanup: Cleanup;
  outage: Pick<Outage, "waitPolling">;
  sweep(): Promise<void>;
  removeLeftovers(): Promise<void>;
  /** Told once each time a gate starts waiting for space. */
  onDiskWait(): void;
}

const lowDisk = (free: number) =>
  `[run] waiting: low disk (${(free / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} GB free)`;

export async function diskFailure(
  deps: Pick<DiskDeps, "root" | "freeSpace" | "diskFloor">,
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
// Logs the free space and waits for one probe interval, or until the run is stopped.
export async function waitOneProbe(
  deps: Pick<DiskDeps, "root" | "freeSpace" | "clock" | "stop">,
): Promise<void> {
  console.log(lowDisk(await deps.freeSpace(deps.root)));
  await deps.clock.wait(PROBE_EVERY_MS, deps.stop.stopping.signal);
}
export async function waitForLockDisk(
  deps: Pick<DiskDeps, "root" | "freeSpace" | "clock" | "stop">,
): Promise<boolean> {
  await waitOneProbe(deps);
  return !interrupted(deps.stop);
}
export async function waitForDisk(
  deps: DiskDeps,
  signal: AbortSignal = deps.stop.stopping.signal,
  poll = false,
): Promise<boolean> {
  const stopped = () => interrupted(deps.stop) || signal.aborted;
  let free = await deps.freeSpace(deps.root);
  if (free >= deps.diskFloor) return true;
  // The night cleanup gets its chance to free space before the gate decides.
  await deps.removeLeftovers();
  await deps.sweep();
  free = await deps.freeSpace(deps.root);
  if (free < deps.diskFloor) deps.onDiskWait();
  while (free < deps.diskFloor && !stopped()) {
    deps.disk.low = true;
    console.log(lowDisk(free));
    if (poll) await deps.outage.waitPolling(PROBE_EVERY_MS, signal);
    else
      await deps.clock.wait(
        PROBE_EVERY_MS,
        AbortSignal.any([deps.stop.stopping.signal, signal]),
      );
    if (!stopped()) {
      if (deps.cleanup.sweepPending) await deps.sweep();
      free = await deps.freeSpace(deps.root);
    }
  }
  const ok = free >= deps.diskFloor;
  if (ok) deps.disk.low = false;
  return !stopped() && ok;
}
