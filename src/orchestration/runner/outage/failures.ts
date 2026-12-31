// Owns failed forge calls while the forge answers: which back off and until when, asking again, and which failures end the run. Leaves being offline to offline.ts and the rate-limit sleep to rate-limit.ts.
import {
  classifyForgeError,
  forgeFacts,
} from "../../../adapters/forge/index.ts";
import { LocalInputError } from "../../../adapters/tracker/index.ts";
import { RankingError } from "../../../domain/rankers/index.ts";
import { HostError } from "../../../infrastructure/utils/index.ts";
import type { Control } from "../control/index.ts";
import type { Project } from "../project/index.ts";
import type { Offline } from "./offline.ts";
import type { RateLimit } from "./rate-limit.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

// A forge or tracker read failed while filling; `key` names the read, `cause` is the original error.
export class FillReadFailed extends Error {
  key: string;
  constructor(key: string, cause: unknown) {
    super(String((cause as Error)?.message ?? cause), { cause });
    this.key = key;
  }
}
// An expired forge login: it ends the run, and active stages are cancelled rather than left to finish.
export class ForgeAuthError extends HostError {}

export type Failures = ReturnType<typeof createFailures>;

export function createFailures({
  project: { config, clock },
  control: { stopping },
  offline,
  limit,
}: {
  project: Pick<Project, "config" | "clock">;
  control: Control;
  offline: Offline;
  limit: RateLimit;
}) {
  // Until the run begins, a failed call just throws.
  let retrying = false;
  // Online forge calls failing now, by call: when it started failing and when to try it again.
  const failing = new Map<
    string,
    { since: number; failures: number; until: number }
  >();

  // An online forge call failed. A rate limit sleeps to the reset and returns 0, an expired login ends the run,
  // anything else is noted for backoff (1, 2, 4… up to 15 min) and returns the delay; an hour of it ends the run.
  async function failed(key: string, error: unknown): Promise<number> {
    const message = String((error as Error)?.message ?? error).slice(0, 500);
    const kind = classifyForgeError(error);
    if (kind === "auth")
      throw new ForgeAuthError(`forge login expired (${key}): ${message}`);
    if (kind === "rate-limit") {
      await limit.sleep(message);
      return 0;
    }
    const now = clock.now();
    let entry = failing.get(key);
    // A call that was not asked again near its deadline (the issue left the list, a pause) is not failing nonstop.
    if (!entry || now - entry.until > 15 * MINUTE_MS)
      entry = { since: now, failures: 0, until: now };
    if (now - entry.since >= HOUR_MS)
      throw new HostError(`${key} has failed nonstop for 1 h: ${message}`);
    entry.failures++;
    const delay = Math.min(
      MINUTE_MS * 2 ** (entry.failures - 1),
      15 * MINUTE_MS,
    );
    entry.until = now + delay;
    failing.set(key, entry);
    console.log(
      `[run] ${key} failed (${message}); trying again in ${delay / MINUTE_MS} min`,
    );
    return delay;
  }
  // A read failed while filling. Offline or rate limited, the pass starts over; otherwise the backoff is only noted:
  // running work and quota polls carry on, and the read is asked again once it ends.
  async function readFailed(
    error: FillReadFailed,
  ): Promise<"start-over" | "backing-off"> {
    if (await offline.offlineAfter(error.cause)) return "start-over";
    return (await failed(error.key, error.cause))
      ? "backing-off"
      : "start-over";
  }
  function backingOff(key: string): boolean {
    const entry = failing.get(key);
    return !!entry && clock.now() < entry.until;
  }
  const fillBackingOff = (now: number): boolean =>
    [...failing].some(
      ([key, entry]) => key.startsWith("fill ") && now < entry.until,
    );
  function retryAt(since: number): number | undefined {
    const times = [...failing.values()]
      .map((entry) => entry.until)
      .filter((until) => until > since);
    return times.length ? Math.min(...times) : undefined;
  }
  // Runs one call for one issue; a failure skips just that issue until its backoff ends.
  // With `wait`, a transient failure waits out its backoff here and asks again instead of skipping.
  async function guarded<T>(
    key: string,
    call: () => Promise<T>,
    wait = false,
  ): Promise<T | undefined> {
    if (!retrying) return await call();
    if (!wait && backingOff(key)) return undefined;
    for (;;) {
      await limit.gate();
      try {
        const value = await call();
        failing.delete(key);
        return value;
      } catch (error) {
        if (error instanceof HostError || error instanceof RankingError)
          throw error;
        // Going offline mid-read: a skipped read is not a verdict, so fill waits for the network and asks again.
        if (await offline.offlineAfter(error))
          throw wait ? error : new FillReadFailed(key, error);
        // A rate limit sleeps to the reset; then the same call is asked again.
        const delay = await failed(key, error);
        if (wait) {
          if (delay) await limit.waitPolling(delay);
          if (stopping.aborted) throw error;
        } else if (delay || stopping.aborted) return undefined;
      }
    }
  }
  // Marks a failure of a forge or tracker read under its own `key`, so only those back off (a local input error or anything else ends the run).
  async function read<T>(key: string, call: () => Promise<T>): Promise<T> {
    if (!retrying) return await call();
    await limit.gate();
    try {
      const value = await call();
      failing.delete(key);
      return value;
    } catch (error) {
      if (
        error instanceof RankingError ||
        error instanceof HostError ||
        error instanceof LocalInputError
      )
        throw error;
      throw new FillReadFailed(key, error);
    }
  }

  return {
    retrying: () => retrying,
    // A local forge has no network to retry: its errors surface at once.
    begin: () => {
      retrying = !forgeFacts[config.forge].local;
    },
    failed,
    readFailed,
    backingOff,
    recovered: (key: string) => void failing.delete(key),
    fillBackingOff,
    retryAt,
    guarded,
    read,
  };
}
