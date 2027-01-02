// Owns the levels that catch a failure no step handled: a pass that ran out of disk goes again, anything else ends the run. Leaves a failed read, which only starts the pass over or backs off, to start-work.ts, and freeing space to workspace/.
import type { StopReason } from "../../../domain/outcome/index.ts";
import { RankingError } from "../../../domain/rankers/index.ts";
import { ForgeAuthError } from "../outage/index.ts";
import type { LoopRun } from "./record.ts";

// A pass that failed for want of disk space waits for it and goes again; any other failure is passed on.
export async function recoverPass(
  loop: LoopRun,
  pass: () => Promise<StopReason | undefined>,
): Promise<StopReason | undefined> {
  const { workspace } = loop;
  try {
    return await pass();
  } catch (error) {
    if (!(await workspace.isDiskFailure(error))) throw error;
    loop.failure = undefined;
    if (await workspace.recover(error)) return undefined;
    await settled(loop);
    return { kind: "interrupted" };
  }
}

// Only host faults (and ranking failures) end the run: nothing new starts, and in-flight stages end first.
export async function endOnFault(
  loop: LoopRun,
  body: () => Promise<StopReason>,
): Promise<StopReason> {
  try {
    return await body();
  } catch (error) {
    loop.control.stop();
    if (error instanceof RankingError || error instanceof ForgeAuthError)
      loop.agents.scheduler.stop();
    await settled(loop);
    return { kind: "host-error", error: error as Error };
  }
}

// A promise settling here can still add another; wait until none is left.
async function settled({ inflight }: LoopRun): Promise<void> {
  while (inflight.size) await Promise.all(inflight);
}
