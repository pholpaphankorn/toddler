// Owns the free-disk checks and the gate before work starts: telling a disk failure from another, waiting for space and the forge, and running an action again after a full disk. Leaves freeing space to sweep.ts and leftovers.ts and the offline wait to outage/.
import { statfs } from "node:fs/promises";
import { AttentionError } from "../../../domain/jobs/index.ts";
import { RankingError } from "../../../domain/rankers/index.ts";
import { HostError } from "../../../infrastructure/utils/index.ts";
import type { Control } from "../control/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import type { Leftovers } from "./leftovers.ts";
import type { Sweeper } from "./sweep.ts";

const CHECK_EVERY_MS = 5 * 60_000;

const statFree = async (path: string) => {
  const disk = await statfs(path);
  return disk.bavail * disk.bsize;
};
const lowDisk = (free: number) =>
  `[run] waiting: low disk (${(free / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} GB free)`;

export interface DiskInputs {
  freeSpace?: (root: string) => Promise<number>;
  // Free bytes below which no new stage starts (the machine settings' diskFloorGb in a real run).
  diskFloor?: number;
}

export function createDisk({
  project: { root, clock, night },
  control,
  outage,
  sweeper,
  leftovers,
  host: { freeSpace = statFree, diskFloor = 5_000_000_000 } = {},
}: {
  project: Project;
  control: Control;
  outage: Outage;
  sweeper: Sweeper;
  leftovers: Leftovers;
  host?: DiskInputs;
}) {
  const free = () => freeSpace(root);
  // True while the gate holds new stages for low disk.
  let low = false;

  async function isDiskFailure(error: unknown): Promise<boolean> {
    if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") return true;
    if (
      error instanceof HostError ||
      error instanceof RankingError ||
      error instanceof AttentionError
    )
      return false;
    try {
      return (await free()) < diskFloor;
    } catch {
      return false;
    }
  }
  // Logs the free space and waits for one check interval, or until the run is stopped.
  async function waitOneCheck(): Promise<void> {
    console.log(lowDisk(await free()));
    await clock.wait(CHECK_EVERY_MS, control.stopping);
  }
  async function waitForDisk(
    signal: AbortSignal = control.stopping,
    poll = false,
  ): Promise<boolean> {
    const stopped = () => control.stopped || signal.aborted;
    let space = await free();
    if (space >= diskFloor) return true;
    // The night cleanup gets its chance to free space before the gate decides.
    await leftovers.remove();
    await sweeper.sweep();
    space = await free();
    if (space < diskFloor)
      night?.note({ wait: "disk floor", what: "low disk" });
    while (space < diskFloor && !stopped()) {
      low = true;
      console.log(lowDisk(space));
      if (poll) await outage.waitPolling(CHECK_EVERY_MS, signal);
      else
        await clock.wait(
          CHECK_EVERY_MS,
          AbortSignal.any([control.stopping, signal]),
        );
      if (!stopped()) {
        if (sweeper.sweepPending()) await sweeper.sweep();
        space = await free();
      }
    }
    const ok = space >= diskFloor;
    if (ok) low = false;
    return !stopped() && ok;
  }
  async function ready(
    signal: AbortSignal = control.stopping,
    poll = false,
  ): Promise<boolean> {
    do {
      await outage.waitOnline();
      if (outage.isOffline() && control.stopped) return false;
      if (!(await waitForDisk(signal, poll))) return false;
    } while (outage.isOffline());
    return true;
  }
  async function recover(error: unknown): Promise<boolean> {
    if (
      (error as NodeJS.ErrnoException)?.code === "ENOSPC" &&
      (await free()) >= diskFloor
    ) {
      await sweeper.sweep();
      await waitOneCheck();
    }
    return await ready();
  }

  return {
    isDiskFailure,
    waitForDisk: () => waitForDisk(),
    ready,
    recover,
    async waitForLockDisk(): Promise<boolean> {
      await waitOneCheck();
      return !control.stopped;
    },
    async retry<T>(action: () => Promise<T>): Promise<T> {
      for (;;) {
        try {
          return await action();
        } catch (error) {
          if (!(await isDiskFailure(error))) throw error;
          if (!(await recover(error))) throw error;
        }
      }
    },
    report: () => ({ diskLow: low }),
  };
}
