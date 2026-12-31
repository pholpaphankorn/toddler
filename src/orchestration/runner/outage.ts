// Owns the forge outage handling and all of its state: failures and backoff, the rate-limit sleep, the polling waits and the offline waits. Leaves the run loop, the fill pass and what a failure ends to loop.ts.
import {
  classifyForgeError,
  forgeFacts,
  type Cost,
  type ForgeKind,
} from "../../adapters/forge/index.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import { RankingError } from "../../domain/rankers/index.ts";
import { LocalInputError } from "../../adapters/tracker/index.ts";
import type { Command } from "../../infrastructure/utils/index.ts";
import type { Clock, Scheduler } from "../scheduler/index.ts";
import type { Timing } from "../../domain/timing/index.ts";
import { PROBE_EVERY_MS } from "./disk.ts";
import { interrupted, type Stop } from "./stop.ts";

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

// The account's forge budget shared with other runs.
export interface Account {
  charge(
    cost: Cost,
    signal?: AbortSignal,
    sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>,
  ): Promise<boolean>;
  cooldown(until: number): Promise<void>;
}

export interface OutageDeps {
  root: string;
  forge: ForgeKind;
  clock: Clock;
  stop: Stop;
  // Quota polling carries on inside a forge cooldown.
  scheduler: Pick<Scheduler, "nextPollAt" | "poll">;
  gh: Command;
  timing?: Timing;
  // Whether the forge's host answers; none for forge `none`, which has nothing to probe.
  probe?: () => Promise<boolean>;
  account?: Account;
}

export interface Outage {
  // Set once the run (or its startup lookup) is online: only then do forge failures sleep or back off; planning lets them throw.
  retrying: boolean;
  readonly offline: boolean;
  readonly offlineSince?: number;
  // Whether a rate-limit sleep is running.
  readonly limited: boolean;
  readonly rateLimitedMs: number;
  readonly offlineMs: number;
  forgeFailed(key: string, error: unknown): Promise<number>;
  readFailed(error: FillReadFailed): Promise<"start-over" | "backing-off">;
  backingOff(key: string): boolean;
  recovered(key: string): void;
  fillBackingOff(now: number): boolean;
  retryAt(since: number): number | undefined;
  guarded<T>(
    key: string,
    call: () => Promise<T>,
    wait?: boolean,
  ): Promise<T | undefined>;
  forgeRead<T>(key: string, call: () => Promise<T>): Promise<T>;
  gate(): Promise<void>;
  pay(cost: Cost, write: boolean): Promise<boolean>;
  holdAccount(): Promise<void>;
  rateLimitSleep(message: string): Promise<boolean>;
  waitPolling(ms: number, signal?: AbortSignal): Promise<void>;
  offlineAfter(error: unknown): Promise<boolean>;
  waitOnline(): Promise<void>;
  end(): void;
}

export function createOutage(deps: OutageDeps): Outage {
  const { clock, stop, scheduler, account } = deps;
  const stopping = stop.stopping.signal;
  let retrying = false;
  // Online forge calls failing now, by call: when it started failing and when to try it again.
  const failing = new Map<
    string,
    { since: number; failures: number; until: number }
  >();
  // The rate-limit sleep running now, shared by every caller; answers false when a stop cut it short.
  let limited: Promise<boolean> | undefined;
  let rateLimitedMs = 0;
  // Set while the forge is unreachable; the time it went away.
  let offlineSince: number | undefined;
  let offlineSpan: ((more?: Record<string, unknown>) => void) | undefined;
  let offlineMs = 0;
  let waiting: Promise<void> | undefined;

  // An online forge call failed. A rate limit sleeps to the reset and returns 0, an expired login ends the run,
  // anything else is noted for backoff (1, 2, 4… up to 15 min) and returns the delay; an hour of it ends the run.
  async function forgeFailed(key: string, error: unknown): Promise<number> {
    const message = String((error as Error)?.message ?? error).slice(0, 500);
    const kind = classifyForgeError(error);
    if (kind === "auth")
      throw new ForgeAuthError(`forge login expired (${key}): ${message}`);
    if (kind === "rate-limit") {
      await rateLimitSleep(message);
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
    if (await offlineAfter(error.cause)) return "start-over";
    return (await forgeFailed(error.key, error.cause))
      ? "backing-off"
      : "start-over";
  }
  function backingOff(key: string): boolean {
    const entry = failing.get(key);
    return !!entry && clock.now() < entry.until;
  }
  // Whether a read the fill needs is still waiting out its backoff.
  const fillBackingOff = (now: number): boolean =>
    [...failing].some(
      ([key, entry]) => key.startsWith("fill ") && now < entry.until,
    );
  // When the soonest backed-off call may run again (possibly already), if one is owed a retry: a backoff that ends after `since`.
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
      await gate();
      try {
        const value = await call();
        failing.delete(key);
        return value;
      } catch (error) {
        if (error instanceof HostError || error instanceof RankingError)
          throw error;
        // Going offline mid-read: a skipped read is not a verdict, so fill waits for the network and asks again.
        if (await offlineAfter(error))
          throw wait ? error : new FillReadFailed(key, error);
        // A rate limit sleeps to the reset; then the same call is asked again.
        const delay = await forgeFailed(key, error);
        if (wait) {
          if (delay) await waitPolling(delay);
          if (stopping.aborted) throw error;
        } else if (delay || stopping.aborted) return undefined;
      }
    }
  }
  // Marks a failure of a forge or tracker read under its own `key`, so only those back off (a local input error or anything else ends the run).
  async function forgeRead<T>(key: string, call: () => Promise<T>): Promise<T> {
    if (!retrying) return await call();
    await gate();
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
  // Sleeps `ms` inside a forge cooldown while quota polling carries on at its fixed interval.
  async function waitPolling(
    ms: number,
    signal: AbortSignal = stopping,
    // False for a wait only `signal` ends, such as a delivery a graceful stop lets finish.
    stoppable = true,
  ): Promise<void> {
    const deadline = clock.now() + ms;
    for (;;) {
      const due = interrupted(stop) ? undefined : scheduler.nextPollAt();
      const until = due === undefined ? deadline : Math.min(deadline, due);
      await clock.wait(
        Math.max(0, until - clock.now()),
        stoppable ? AbortSignal.any([stopping, signal]) : signal,
      );
      if ((stoppable && stopping.aborted) || signal.aborted) return;
      if (due !== undefined && clock.now() >= due) await scheduler.poll();
      if (clock.now() >= deadline) return;
    }
  }
  // Resolves once no rate-limit sleep is running: no new forge call starts while the forge is limited.
  async function gate(): Promise<void> {
    while (limited) await limited;
  }
  // Pays for one forge call from the account's shared budget, waiting there when it must; false when a stop ended the wait.
  // A graceful stop lets a write finish, so only a forced stop ends its wait.
  async function pay(cost: Cost, write: boolean): Promise<boolean> {
    const paid = await account?.charge(
      cost,
      write ? stop.forced.signal : stopping,
      // Hold through the run's own wait so quota polling carries on, and count it as rate-limited time.
      async (ms, signal) => {
        const from = clock.now();
        await waitPolling(ms, signal, false);
        rateLimitedMs += clock.now() - from;
      },
    );
    return paid !== false;
  }
  // When the forge's rate limit resets (from `gh api rate_limit`), or 15 min from now when that can't be read.
  // Every run on the account is held until then too.
  async function rateLimitReset(): Promise<number> {
    let reset = clock.now() + 15 * MINUTE_MS;
    if (forgeFacts[deps.forge].rateLimitApi)
      try {
        const { resources } = JSON.parse(
          await deps.gh("gh", ["api", "rate_limit"], { cwd: deps.root }),
        ) as {
          resources: Record<string, { remaining: number; reset: number }>;
        };
        const ends = Object.values(resources)
          .filter((limit) => limit.remaining === 0)
          .map((limit) => limit.reset * 1000);
        if (ends.length) reset = Math.max(...ends);
      } catch {}
    await account?.cooldown(reset);
    return reset;
  }
  // Holds every other run on the account until the real reset, without sleeping here.
  async function holdAccount(): Promise<void> {
    if (account) await rateLimitReset();
  }
  // Sleeps until the forge's rate limit resets. Every caller gets the one promise itself, not a copy, so a budgeted call that was refused goes again before those held at the gate.
  function rateLimitSleep(message: string): Promise<boolean> {
    return (limited ??= (async () => {
      const reset = await rateLimitReset();
      const from = clock.now();
      console.log(
        `[run] forge rate limited (${message}); sleeping until ${new Date(reset).toISOString()}`,
      );
      await waitPolling(Math.max(1000, reset - from));
      rateLimitedMs += clock.now() - from;
      return !stopping.aborted;
    })().finally(() => (limited = undefined)));
  }
  // After a failed network call or stage: true when the forge is unreachable, and the run goes offline.
  async function offlineAfter(error: unknown): Promise<boolean> {
    if (offlineSince !== undefined) return true;
    if (!deps.probe || (await deps.probe())) return false;
    if (offlineSince === undefined) {
      offlineSince = clock.now();
      offlineSpan = deps.timing?.span("offline");
      console.log(
        `[run] offline: ${String((error as Error)?.message ?? error).slice(0, 500)}`,
      );
    }
    return true;
  }
  // Resolves at once while online; offline, probes every 5 minutes until the forge answers (or the run is interrupted).
  function waitOnline(): Promise<void> {
    if (offlineSince === undefined) return Promise.resolve();
    const since = offlineSince;
    return (waiting ??= (async () => {
      let hours = 1;
      while (!interrupted(stop)) {
        await clock.wait(PROBE_EVERY_MS, stopping);
        if (interrupted(stop)) return;
        if (await deps.probe!()) {
          const away = clock.now() - since;
          offlineMs += away;
          offlineSince = undefined;
          offlineSpan?.({ result: "online" });
          offlineSpan = undefined;
          console.log(
            `[run] back online after ${Math.round(away / MINUTE_MS)} min`,
          );
          return;
        }
        while (clock.now() - since >= hours * HOUR_MS) {
          console.log(`[run] still offline after ${hours} h`);
          hours++;
        }
      }
    })().finally(() => (waiting = undefined)));
  }

  return {
    get retrying() {
      return retrying;
    },
    set retrying(value: boolean) {
      retrying = value;
    },
    get offline() {
      return offlineSince !== undefined;
    },
    get offlineSince() {
      return offlineSince;
    },
    get limited() {
      return limited !== undefined;
    },
    get rateLimitedMs() {
      return rateLimitedMs;
    },
    // The time offline so far, an outage still running included.
    get offlineMs() {
      return (
        offlineMs +
        (offlineSince === undefined ? 0 : clock.now() - offlineSince)
      );
    },
    forgeFailed,
    readFailed,
    backingOff,
    // The call under that key worked again.
    recovered: (key) => void failing.delete(key),
    fillBackingOff,
    retryAt,
    guarded,
    forgeRead,
    gate,
    pay,
    holdAccount,
    rateLimitSleep,
    waitPolling: (ms, signal) => waitPolling(ms, signal),
    offlineAfter,
    waitOnline,
    // The run ended: an outage still running closes its timing span.
    end: () => {
      offlineSpan?.({ result: "run ended" });
      offlineSpan = undefined;
    },
  };
}
