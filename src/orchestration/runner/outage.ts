// Owns the forge outage handling: failures and backoff, the rate-limit sleep, the polling waits and the offline waits. Leaves the run loop, the fill pass and what a failure ends to index.ts.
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

const HOUR_MS = 60 * 60_000;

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

// Live views of what the outage handling uses, so a collaborator replaced on the Runner (a test double) is the one used.
export interface OutageDeps {
  root: string;
  config: { forge: ForgeKind };
  clock: Clock;
  stopping: AbortController;
  /** Aborted only by a forced stop; waits on writes that must finish a graceful stop end here. */
  deliverySignal?: AbortSignal;
  interrupted: boolean;
  scheduler: Scheduler;
  ghCommand: Command;
  timing?: Timing;
  probe?: () => Promise<boolean>;
  failing: Map<string, { since: number; failures: number; until: number }>;
  limited?: Promise<void>;
  waiting?: Promise<void>;
  retrying: boolean;
  /** The account's budget shared with other runs, when there is one. */
  account?: {
    charge(
      cost: Cost,
      signal?: AbortSignal,
      sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>,
    ): Promise<boolean>;
    cooldown(until: number): Promise<void>;
  };
  offlineSince?: number;
  offlineMs: number;
  rateLimitedMs: number;
  offlineSpan?: (more?: Record<string, unknown>) => void;
}

// An online forge call failed. A rate limit sleeps to the reset and returns 0, an expired login ends the run,
// anything else is noted for backoff (1, 2, 4… up to 15 min) and returns the delay; an hour of it ends the run.
export async function forgeFailed(
  deps: OutageDeps,
  key: string,
  error: unknown,
): Promise<number> {
  const message = String((error as Error)?.message ?? error).slice(0, 500);
  const kind = classifyForgeError(error);
  if (kind === "auth")
    throw new ForgeAuthError(`forge login expired (${key}): ${message}`);
  if (kind === "rate-limit") {
    await rateLimitSleep(deps, message);
    return 0;
  }
  const now = deps.clock.now();
  let entry = deps.failing.get(key);
  // A call that was not asked again near its deadline (the issue left the list, a pause) is not failing nonstop.
  if (!entry || now - entry.until > 15 * 60_000)
    entry = { since: now, failures: 0, until: now };
  if (now - entry.since >= HOUR_MS)
    throw new HostError(`${key} has failed nonstop for 1 h: ${message}`);
  entry.failures++;
  const delay = Math.min(60_000 * 2 ** (entry.failures - 1), 15 * 60_000);
  entry.until = now + delay;
  deps.failing.set(key, entry);
  console.log(
    `[run] ${key} failed (${message}); trying again in ${delay / 60_000} min`,
  );
  return delay;
}
export function backingOff(deps: OutageDeps, key: string): boolean {
  const entry = deps.failing.get(key);
  return !!entry && deps.clock.now() < entry.until;
}
// Runs one call for one issue; a failure skips just that issue until its backoff ends.
// With `wait`, a transient failure waits out its backoff here and asks again instead of skipping.
export async function guarded<T>(
  deps: OutageDeps,
  key: string,
  call: () => Promise<T>,
  wait = false,
) {
  if (!deps.retrying) return await call();
  const entry = deps.failing.get(key);
  if (!wait && entry && deps.clock.now() < entry.until) return undefined;
  for (;;) {
    await gate(deps);
    try {
      const value = await call();
      deps.failing.delete(key);
      return value;
    } catch (error) {
      if (error instanceof HostError || error instanceof RankingError)
        throw error;
      // Going offline mid-read: a skipped read is not a verdict, so fill waits for the network and asks again.
      if (await offlineAfter(deps, error))
        throw wait ? error : new FillReadFailed(key, error);
      // A rate limit sleeps to the reset; then the same call is asked again.
      const delay = await forgeFailed(deps, key, error);
      if (wait) {
        if (delay) await waitPolling(deps, delay);
        if (deps.stopping.signal.aborted) throw error;
      } else if (delay || deps.stopping.signal.aborted) return undefined;
    }
  }
}
// Sleeps `ms` inside a forge cooldown while quota polling carries on at its fixed interval.
export async function waitPolling(
  deps: OutageDeps,
  ms: number,
  signal: AbortSignal = deps.stopping.signal,
  // False for a wait only `signal` ends, such as a delivery a graceful stop lets finish.
  stoppable = true,
): Promise<void> {
  const deadline = deps.clock.now() + ms;
  for (;;) {
    const due = deps.interrupted ? undefined : deps.scheduler.nextPollAt();
    const until = due === undefined ? deadline : Math.min(deadline, due);
    await deps.clock.wait(
      Math.max(0, until - deps.clock.now()),
      stoppable ? AbortSignal.any([deps.stopping.signal, signal]) : signal,
    );
    if ((stoppable && deps.stopping.signal.aborted) || signal.aborted) return;
    if (due !== undefined && deps.clock.now() >= due)
      await deps.scheduler.poll();
    if (deps.clock.now() >= deadline) return;
  }
}
// Resolves once no rate-limit sleep is running: no new forge call starts while the forge is limited.
export async function gate(deps: OutageDeps): Promise<void> {
  while (deps.limited) await deps.limited;
}
// When the forge's rate limit resets (from `gh api rate_limit`), or 15 min from now when that can't be read.
// Every run on the account is held until then too.
export async function rateLimitReset(deps: OutageDeps): Promise<number> {
  let reset = deps.clock.now() + 15 * 60_000;
  if (forgeFacts[deps.config.forge].rateLimitApi)
    try {
      const { resources } = JSON.parse(
        await deps.ghCommand("gh", ["api", "rate_limit"], { cwd: deps.root }),
      ) as {
        resources: Record<string, { remaining: number; reset: number }>;
      };
      const ends = Object.values(resources)
        .filter((limit) => limit.remaining === 0)
        .map((limit) => limit.reset * 1000);
      if (ends.length) reset = Math.max(...ends);
    } catch {}
  await deps.account?.cooldown(reset);
  return reset;
}
// Sleeps until the forge's rate limit resets.
export function rateLimitSleep(
  deps: OutageDeps,
  message: string,
): Promise<void> {
  return (deps.limited ??= (async () => {
    const reset = await rateLimitReset(deps);
    const from = deps.clock.now();
    console.log(
      `[run] forge rate limited (${message}); sleeping until ${new Date(reset).toISOString()}`,
    );
    await waitPolling(deps, Math.max(1000, reset - from));
    deps.rateLimitedMs += deps.clock.now() - from;
  })().finally(() => (deps.limited = undefined)));
}
// After a failed network call or stage: true when the forge is unreachable, and the run goes offline.
export async function offlineAfter(
  deps: OutageDeps,
  error: unknown,
): Promise<boolean> {
  if (deps.offlineSince !== undefined) return true;
  if (!deps.probe || (await deps.probe())) return false;
  if (deps.offlineSince === undefined) {
    deps.offlineSince = deps.clock.now();
    deps.offlineSpan = deps.timing?.span("offline");
    console.log(
      `[run] offline: ${String((error as Error)?.message ?? error).slice(0, 500)}`,
    );
  }
  return true;
}
// Resolves at once while online; offline, probes every 5 minutes until the forge answers (or the run is interrupted).
export function waitOnline(deps: OutageDeps): Promise<void> {
  if (deps.offlineSince === undefined) return Promise.resolve();
  return (deps.waiting ??= (async () => {
    const since = deps.offlineSince!;
    let hours = 1;
    while (!deps.interrupted) {
      await deps.clock.wait(PROBE_EVERY_MS, deps.stopping.signal);
      if (deps.interrupted) return;
      if (await deps.probe!()) {
        const away = deps.clock.now() - since;
        deps.offlineMs += away;
        deps.offlineSince = undefined;
        deps.offlineSpan?.({ result: "online" });
        deps.offlineSpan = undefined;
        console.log(`[run] back online after ${Math.round(away / 60_000)} min`);
        return;
      }
      while (deps.clock.now() - since >= hours * HOUR_MS) {
        console.log(`[run] still offline after ${hours} h`);
        hours++;
      }
    }
  })().finally(() => (deps.waiting = undefined)));
}
// Marks a failure of a forge or tracker read under its own `key`, so only those back off (a local input error or anything else ends the run).
export async function forgeRead<T>(
  deps: OutageDeps,
  key: string,
  call: () => Promise<T>,
): Promise<T> {
  if (!deps.retrying) return await call();
  await gate(deps);
  try {
    const value = await call();
    deps.failing.delete(key);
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
