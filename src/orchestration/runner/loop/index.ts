// Owns the run loop, in the shape of its flow chart: start up, one pass over and over (get ready, start work, decide next, wait or stop), finish. Leaves each box to the file named like it, and what a failure ends to failure-levels.ts.
import type { RunOutcome, StopReason } from "../../../domain/outcome/index.ts";
import { decideNext, takeStock } from "./decide-next.ts";
import { endOnFault, recoverPass } from "./failure-levels.ts";
import { finish, outcome } from "./finish.ts";
import { getReady } from "./get-ready.ts";
import { createLoopRun, type LoopParts, type LoopRun } from "./record.ts";
import { startUp } from "./start-up.ts";
import { startWork } from "./start-work.ts";
import { waitOrStop } from "./wait-or-stop.ts";

// Goes on until the work is done or the run is stopped. `swept` says the session already swept, so starting up does not do it again.
export type RunLoop = (
  baseBranch: string,
  swept?: boolean,
) => Promise<RunOutcome>;

export const createLoop =
  (parts: LoopParts): RunLoop =>
  (baseBranch, swept = false) =>
    run(createLoopRun(parts), baseBranch, swept);

async function run(
  loop: LoopRun,
  baseBranch: string,
  swept: boolean,
): Promise<RunOutcome> {
  const stop = await endOnFault(loop, async () => {
    await startUp(loop, baseBranch, swept);
    let stop: StopReason | undefined;
    while (!stop) stop = await recoverPass(loop, () => onePass(loop));
    return stop;
  });
  await finish(loop, stop);
  return outcome(loop, stop);
}

// Undefined to go again, or why the run stops.
async function onePass(loop: LoopRun): Promise<StopReason | undefined> {
  const pass = await getReady(loop);
  const started = await startWork(loop, pass);
  // Taken in one step with no wait before the decision, so no work can end or fail unseen in between.
  const next = decideNext(takeStock(loop, pass, started));
  return waitOrStop(loop, pass, next);
}
