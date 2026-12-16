// Owns renewing a provider login on the host and turning a failed stage into a StageFailure, stopping the provider on a limit. Leaves deciding when to renew and what a failure ends to index.ts.
import { providerAdapters } from "../providers/index.ts";
import type { Provider } from "../config/index.ts";
import type { Reservation, Scheduler } from "../scheduler.ts";
import { StageFailure } from "../stage/errors.ts";

// Per provider: the renewal in flight and how many have succeeded, so parallel stages share one renewal.
export type Renewals = Map<
  Provider,
  { running?: Promise<boolean>; generation: number }
>;

// One host renewal at a time, shared by every stage waiting on it. A stage that started before a renewal finished already has its answer and retries without renewing again.
export async function renew(
  renewals: Renewals,
  provider: Provider,
  seen: number,
  minLeftMs?: number,
): Promise<boolean> {
  const state = renewals.get(provider) ?? { generation: 0 };
  renewals.set(provider, state);
  if (state.generation > seen) return true;
  state.running ??= providerAdapters[provider]
    .renewLogin(minLeftMs)
    .catch(() => false)
    .then((ok) => {
      state.running = undefined;
      if (ok) {
        state.generation++;
        console.log(`[login] ${provider} renewed`);
      }
      return ok;
    });
  return state.running;
}
export async function failed(
  scheduler: Scheduler,
  error: unknown,
  provider: Provider,
  reservation: Reservation,
  started?: number,
): Promise<StageFailure> {
  const { limit, log, plain, note, agentFailed } = error as StageFailure;
  // A limit refusal stops the provider; with no signal a reading decides. The callers then see it unavailable and put the job back to ready.
  // An agent's own exit is judged only by a reading begun after the stage started: the kept one may predate a limit reached since.
  if (limit) scheduler.limitStop(provider, reservation.model, limit);
  else if (!reservation.signal.aborted)
    await scheduler.refresh(
      agentFailed && started !== undefined
        ? { provider, since: started }
        : undefined,
    );
  const failure = new StageFailure(
    (error as Error).message,
    log,
    limit,
    plain,
    note,
  );
  failure.reviewStdout = (error as StageFailure).reviewStdout;
  (failure as NodeJS.ErrnoException).code = (
    error as NodeJS.ErrnoException
  ).code;
  return failure;
}
