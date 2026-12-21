// Owns reading and throttling a provider's usage (shared, cached, backed off); leaves stop decisions to engine.ts and run-time state to index.ts.
import type { Defaults, Provider } from "../config/index.ts";
import { adapter } from "../../infrastructure/utils/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import {
  LoginError,
  RateLimitedError,
  ScopeError,
} from "../../adapters/providers/index.ts";
import type { MachineStore } from "../../infrastructure/utils/index.ts";
import {
  validateUsage,
  type Reading,
  type Window,
} from "../../infrastructure/utils/index.ts";

export const HOUR_MS = 3_600_000;

export type { Window, Reading };
// With `since` (ms epoch), only a read begun after that time will do: a kept reading begun earlier is read again.
export type ReadUsage = (
  provider: Provider,
  config: Defaults,
  since?: number,
) => Promise<Reading>;

export function weeklyLeft(
  reading: Reading,
  model: string,
  provider: Provider,
): number {
  return Math.min(
    reading.weekly?.remainingPercent ?? 100,
    ...Object.entries(reading.weeklyByModel)
      .filter(([label]) =>
        providerAdapters[provider].modelMatches(label, model),
      )
      .map(([, window]) => window.remainingPercent),
  );
}
// One network read per provider per quotaReadGapMs: every stage start, fill and poll refreshes, and the Claude endpoint answers 429 when hit that often.
export function throttled(read: ReadUsage, now = Date.now): ReadUsage {
  const last = new Map<Provider, { at: number; reading: Promise<Reading> }>();
  return (provider, config, since) => {
    const hit = last.get(provider);
    if (
      hit &&
      now() - hit.at < config.quotaReadGapMs &&
      (since === undefined || hit.at > since)
    )
      return hit.reading;
    const reading = read(provider, config);
    last.set(provider, { at: now(), reading });
    return reading;
  };
}
export const readUsage = throttled(fetchUsage);

export const BACKOFF_CAP_MS = HOUR_MS;
interface SharedQuota {
  readAt?: number;
  reading?: Reading;
  // A failed read, kept for the interval so a failing endpoint is not hit by every refresh of every run.
  error?: string;
  // The endpoint refuses this login's scope; every run reads its quota from stage streams instead.
  scope?: boolean;
  backoffUntil?: number;
  // A run is reading right now (outside the lock).
  claimedAt?: number;
}
// One reading per provider in the machine's shared state: reused for quotaReadGapMs by every run, so one network read per interval.
// A 429 or 403 sets one back-off for the provider (Retry-After, else 5 min, at most 1 h); every run's read fails with it until it ends.
export function sharedUsage(
  store: MachineStore,
  read: ReadUsage = fetchUsage,
  now: () => number = Date.now,
  seen: { read?: (provider: Provider) => void; backoff?: () => void } = {},
): ReadUsage {
  // The lock is held only to check and mark the entry and to write the result, never during the network read.
  return async (provider, config, since) => {
    const name = `quota-${provider}.json`;
    const staleClaimMs = 2 * config.quotaTimeoutMs + 5_000;
    const giveUp = Date.now() + staleClaimMs;
    for (;;) {
      const at = now();
      const decision = await store.withLock(() => {
        const entry = store.readLocked<SharedQuota>(name) ?? {};
        const wait = (entry.backoffUntil ?? 0) - at;
        if (wait > 0) {
          seen.backoff?.();
          throw new RateLimitedError(wait, "shared back-off");
        }
        if (
          entry.readAt !== undefined &&
          at - entry.readAt < config.quotaReadGapMs &&
          (since === undefined || entry.readAt > since)
        ) {
          if (entry.reading) return { reading: entry.reading };
          if (entry.scope) throw new ScopeError("login has no usage scope");
          if (entry.error !== undefined) throw new Error(entry.error);
        }
        // Another run is reading right now: wait for its result instead of reading too (a crashed reader's claim goes stale).
        if (
          entry.claimedAt !== undefined &&
          at - entry.claimedAt < staleClaimMs &&
          Date.now() < giveUp
        )
          return "wait" as const;
        store.writeLocked(name, { ...entry, claimedAt: at });
        return "read" as const;
      });
      if (typeof decision === "object") return decision.reading;
      if (decision === "wait") {
        await new Promise((r) => setTimeout(r, 25));
        continue;
      }
      seen.read?.(provider);
      let result: SharedQuota;
      let failure: unknown;
      let reading: Reading | undefined;
      try {
        reading = await read(provider, config);
        result = { readAt: at, reading };
      } catch (error) {
        failure = error;
        if (error instanceof RateLimitedError) {
          const ms = Math.min(error.retryAfterMs, BACKOFF_CAP_MS);
          result = { backoffUntil: at + ms };
          failure = new RateLimitedError(ms, error.headers);
          seen.backoff?.();
        } else if (error instanceof ScopeError)
          result = { readAt: at, scope: true };
        else if (error instanceof LoginError) result = {};
        else
          result = {
            readAt: at,
            error: error instanceof Error ? error.message : String(error),
          };
      }
      await store.withLock(() => store.writeLocked(name, result));
      if (reading) return reading;
      throw failure;
    }
  };
}
async function fetchUsage(
  provider: Provider,
  config: Defaults,
): Promise<Reading> {
  const override = process.env[`${provider.toUpperCase()}_USAGE_COMMAND`];
  if (override)
    return validateUsage(
      JSON.parse(await adapter(override, config.quotaTimeoutMs)),
    );
  return validateUsage(await providerAdapters[provider].readUsage(config));
}
