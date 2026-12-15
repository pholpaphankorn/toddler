import { modelsForProvider } from "./config.ts";
import { providers, type Defaults, type Provider } from "./config.ts";
import { adapter } from "./process.ts";
import { providerAdapters } from "./providers/index.ts";
import {
  LoginError,
  RateLimitedError,
  ScopeError,
  type StreamLimit,
} from "./providers/shared.ts";
import { claudeStreamReading } from "./providers/claude.ts";
import { loginMode, type MachineStore } from "./machine.ts";

const HOUR_MS = 3_600_000;
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface Window {
  remainingPercent: number;
  resetsAt: number | null;
}
export interface Reading {
  observedAt: number;
  fiveHour: Window | null;
  weekly: Window | null;
  weeklyByModel: Record<string, Window>;
  // The provider's own yes/no on ordinary usage; null when it gives none.
  allowed: boolean | null;
}
// With `since` (ms epoch), only a read begun after that time will do: a kept reading begun earlier is read again.
export type ReadUsage = (
  provider: Provider,
  config: Defaults,
  since?: number,
) => Promise<Reading>;

export type StopCondition = (input: {
  provider: Provider;
  reading: Reading;
  models: string[];
}) => { reason: string; model?: string }[];
export class StopConditionError extends Error {}

export async function loadStopConditions(
  root: string,
  config: Defaults,
): Promise<StopCondition[]> {
  return Promise.all(
    config.stopConditions.map(async (name) => {
      let condition: StopCondition;
      try {
        const module = await import(pathToFileURL(resolve(root, name)).href);
        if (typeof module.default !== "function")
          throw new Error("default export must be a function");
        condition = module.default;
      } catch (error) {
        throw new StopConditionError(
          `Stop condition module ${name}: ${String((error as Error)?.message ?? error)}`,
        );
      }
      return (input) => {
        try {
          const result = condition(input);
          if (result instanceof Promise) void result.catch(() => {});
          if (
            !Array.isArray(result) ||
            Array.from(result).some(
              (stop) =>
                !stop ||
                typeof stop.reason !== "string" ||
                !stop.reason.trim() ||
                (stop.model !== undefined &&
                  !input.models.includes(stop.model)),
            )
          )
            throw new Error(
              "must return an array of stops with nonempty reasons and valid models synchronously",
            );
          return result;
        } catch (error) {
          throw new StopConditionError(
            `Stop condition module ${name}: ${String((error as Error)?.message ?? error)}`,
          );
        }
      };
    }),
  );
}

export function thresholdCondition(stopAt: Defaults["stopAt"]): StopCondition {
  return ({ provider, reading, models }) => {
    const thresholds = stopAt[provider];
    for (const name of ["fiveHour", "weekly"] as const) {
      const window = reading[name],
        threshold = thresholds[name];
      if (threshold && window && window.remainingPercent <= threshold)
        return [
          {
            reason: `${name} remaining ${window.remainingPercent}% (stop at ${threshold}%)`,
          },
        ];
    }
    const threshold = thresholds.weekly;
    return threshold
      ? models.flatMap((model) => {
          const remaining = weeklyLeft(reading, model, provider);
          return remaining <= threshold
            ? [
                {
                  model,
                  reason: `weekly remaining ${remaining}% (stop at ${threshold}%)`,
                },
              ]
            : [];
        })
      : [];
  };
}

export function allowedCondition(): StopCondition {
  return ({ reading }) =>
    reading.allowed === false
      ? [{ reason: "provider reports ordinary usage not allowed" }]
      : [];
}

// maxAgeMs is the source's 60s contract; a re-check of a throttled reading adds the cache's age.
export function validateUsage(
  value: Reading,
  now = Date.now(),
  maxAgeMs = 60_000,
): Reading {
  if (
    !value ||
    typeof value !== "object" ||
    !Number.isFinite(value.observedAt) ||
    value.observedAt > now + 5_000 ||
    now - value.observedAt > maxAgeMs ||
    !("fiveHour" in value) ||
    !("weekly" in value) ||
    !value.weeklyByModel ||
    typeof value.weeklyByModel !== "object" ||
    Array.isArray(value.weeklyByModel)
  )
    throw new Error(
      "Invalid quota reading; see README for the override JSON contract",
    );
  const window = (entry: Window | null): Window | null => {
    if (entry === null) return null;
    if (
      !entry ||
      !Number.isFinite(entry.remainingPercent) ||
      entry.remainingPercent < 0 ||
      entry.remainingPercent > 100 ||
      (entry.resetsAt !== null && !Number.isFinite(entry.resetsAt))
    )
      throw new Error(
        "Invalid quota window; see README for the override JSON contract",
      );
    return entry.resetsAt !== null && entry.resetsAt <= now / 1000
      ? { ...entry, remainingPercent: 100 }
      : entry;
  };
  return {
    observedAt: value.observedAt,
    allowed: typeof value.allowed === "boolean" ? value.allowed : null,
    fiveHour: window(value.fiveHour),
    weekly: window(value.weekly),
    weeklyByModel: Object.fromEntries(
      Object.entries(value.weeklyByModel).map(([key, entry]) => {
        const checked = window(entry);
        if (!checked) throw new Error("Invalid per-model quota window");
        return [key, checked];
      }),
    ),
  };
}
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
        if (wait > 0) throw new RateLimitedError(wait, "shared back-off");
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
export interface QuotaStop {
  model?: string;
  reason: string;
  // "unverified" is a failed read, "login" a lost login (lifts once the host login check passes).
  kind: "stop" | "unverified" | "login";
}
export class Quotas {
  config: Defaults;
  read: ReadUsage;
  // Stops, keyed by provider (+ model); a fresh reading recomputes them and lifts the ones no condition returns.
  private disabled = new Map<Provider, string>();
  private disabledModels = new Map<Provider, Map<string, string>>();
  // Providers stopped for a lost login, with the command that signs in again; lifted by a passing host login check.
  private loginStopped = new Map<Provider, string>();
  private loginCheckedAt = new Map<Provider, number>();
  // The host login check; tests give a fake.
  checkLogin: (provider: Provider) => Promise<void> = (provider) =>
    providerAdapters[provider].checkLogin();
  // Providers whose current provider-wide stop is a failed read; a good read replaces it.
  private unverified = new Set<Provider>();
  // Reads that keep failing: since when, and when `unverified since` was last logged.
  private unverifiedSince = new Map<Provider, { at: number; logged: number }>();
  // 429 holds: no read of the provider before this time.
  private rateLimitedUntil = new Map<Provider, number>();
  // Stage-stream readings, for a login the usage endpoint refuses.
  stream?: { reading(provider: Provider): Promise<Reading | undefined> };
  now: () => number = Date.now;
  // Run-level interrupt: starts nothing new, outside the stop map, never lifts.
  interrupted = false;
  // Told of every stop; the scheduler aborts the reservations it covers.
  onStop?: (
    provider: Provider,
    model: string | undefined,
    reason: string,
  ) => void;
  private values = new Map<Provider, Reading>();
  refreshing: Promise<void[]> | null = null;
  conditions: StopCondition[];
  constructor(
    config: Defaults,
    read: ReadUsage = readUsage,
    conditions: StopCondition[] = [],
  ) {
    this.config = config;
    this.read = read;
    this.conditions = [
      allowedCondition(),
      thresholdCondition(config.stopAt),
      ...conditions,
    ];
  }
  // The provider's last good reading; undefined before the first one.
  reading(provider: Provider): Reading | undefined {
    return this.values.get(provider);
  }
  // When a 429 hold on the provider ends (ms epoch), if one is running.
  retryAt(provider: Provider): number | undefined {
    const until = this.rateLimitedUntil.get(provider);
    return until !== undefined && until > this.now() ? until : undefined;
  }
  // Providers with a reading, a provider-wide stop or a per-model stop, in the order they first got one.
  providers(of: "reading" | "stop" | "modelStop"): Provider[] {
    return [
      ...(of === "reading"
        ? this.values
        : of === "stop"
          ? this.disabled
          : this.disabledModels
      ).keys(),
    ];
  }
  // Current stops: the provider-wide one first (no model), then per-model ones.
  stops(provider: Provider): QuotaStop[] {
    const wide = this.disabled.get(provider);
    return [
      ...(wide === undefined
        ? []
        : [
            {
              reason: wide,
              kind: this.loginStopped.has(provider)
                ? ("login" as const)
                : this.unverified.has(provider)
                  ? ("unverified" as const)
                  : ("stop" as const),
            },
          ]),
      ...[...(this.disabledModels.get(provider) ?? [])].map(
        ([model, reason]) => ({ model, reason, kind: "stop" as const }),
      ),
    ];
  }
  available(provider: Provider, model?: string): boolean {
    return (
      !this.interrupted &&
      this.config.providers.includes(provider) &&
      this.values.has(provider) &&
      !this.disabled.has(provider) &&
      (model === undefined || !this.disabledModels.get(provider)?.has(model))
    );
  }
  // `cancel: false` blocks new starts without aborting live sessions.
  disable(provider: Provider, reason: string, cancel = true): void {
    if (this.disabled.has(provider)) return;
    this.disabled.set(provider, reason);
    console.log(`[quota] ${provider} stopped: ${reason}`);
    if (cancel) this.onStop?.(provider, undefined, reason);
  }
  // Providers stopped for a lost login, with their sign-in command.
  loginStops(): { provider: Provider; command: string }[] {
    return [...this.loginStopped].map(([provider, command]) => ({
      provider,
      command,
    }));
  }
  // Stops the provider until a host login check passes; `why` says what was seen ("login expired", "no login").
  loginStop(provider: Provider, why: string): void {
    if (this.loginStopped.has(provider)) return;
    const entry = providerAdapters[provider].signIn;
    // Server-mode Claude has no sign-in command: the fix is the operator's setup token.
    const server = provider === "claude" && loginMode() === "server";
    const command = server
      ? "set CLAUDE_CODE_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKEN_FILE"
      : [entry.command, ...entry.login].join(" ");
    this.loginStopped.set(provider, command);
    this.loginCheckedAt.set(provider, this.now());
    const reason = server ? `${why}; ${command}` : `${why}; run ${command}`;
    console.log(`[login] ${provider} stopped: ${reason}`);
    // Replaces any earlier stop (a quota hold, a failed read): the login is what matters now.
    this.disabled.delete(provider);
    this.unverified.delete(provider);
    this.disable(provider, reason);
  }
  disableModel(provider: Provider, model: string, reason: string): void {
    const models = this.disabledModels.get(provider) ?? new Map();
    if (models.has(model)) return;
    models.set(model, reason);
    this.disabledModels.set(provider, models);
    console.log(`[quota] ${provider} (${model}) stopped: ${reason}`);
    this.onStop?.(provider, model, reason);
  }
  // Lifts on the next good read; live sessions carry on.
  private failRead(provider: Provider, error: unknown): void {
    const now = this.now();
    if (!this.unverifiedSince.has(provider))
      this.unverifiedSince.set(provider, { at: now, logged: -Infinity });
    const since = this.unverifiedSince.get(provider)!;
    if (now - since.logged >= HOUR_MS) {
      since.logged = now;
      console.log(
        `[quota] ${provider} unverified since ${new Date(since.at).toTimeString().slice(0, 5)}`,
      );
    }
    if (error instanceof RateLimitedError) {
      this.rateLimitedUntil.set(provider, now + error.retryAfterMs);
      console.log(
        `[quota] ${provider} rate limited; headers: ${error.headers || "none"}`,
      );
      // Replaces an earlier failed-read stop, so the message says why.
      if (this.unverified.has(provider)) this.disabled.delete(provider);
      if (!this.disabled.has(provider)) this.unverified.add(provider);
      this.disable(
        provider,
        `rate limited reading subscription usage, retrying at ${new Date(now + error.retryAfterMs).toTimeString().slice(0, 5)}`,
        false,
      );
      return;
    }
    if (!this.disabled.has(provider)) this.unverified.add(provider);
    this.disable(
      provider,
      `subscription usage could not be verified: ${error instanceof Error ? error.message : error} (run doctor for details)`,
      false,
    );
  }
  // `fresh` asks for a reading of one provider begun after `since`; the others may use a kept reading.
  async refresh(fresh?: {
    provider: Provider;
    since: number;
  }): Promise<void[]> {
    // A refresh already running may use a reading begun before `since`, so a fresh one waits for it and reads again.
    while (this.refreshing) {
      if (!fresh) return this.refreshing;
      await this.refreshing.catch(() => {});
    }
    this.refreshing = Promise.all(
      this.config.providers.map(async (provider) => {
        if (this.loginStopped.has(provider)) {
          // Checked on the quota-read timer, not on every pass.
          if (
            this.now() - (this.loginCheckedAt.get(provider) ?? 0) <
            this.config.quotaReadGapMs
          )
            return;
          this.loginCheckedAt.set(provider, this.now());
          try {
            await this.checkLogin(provider);
          } catch {
            return;
          }
          this.loginStopped.delete(provider);
          this.disabled.delete(provider);
          console.log(`[login] ${provider} stop lifted`);
        }
        // A 429 holds the provider until Retry-After has passed; no read meanwhile.
        if ((this.rateLimitedUntil.get(provider) ?? 0) > this.now()) return;
        this.rateLimitedUntil.delete(provider);
        let usage: Reading;
        try {
          usage = validateUsage(
            await this.read(
              provider,
              this.config,
              fresh?.provider === provider ? fresh.since : undefined,
            ).catch(async (error) => {
              if (!(error instanceof ScopeError)) throw error;
              // Unknown until a stage has shown a reading; a stage starts anyway.
              return (
                (await this.stream?.reading(provider)) ?? {
                  observedAt: Date.now(),
                  allowed: null,
                  fiveHour: null,
                  weekly: null,
                  weeklyByModel: {},
                }
              );
            }),
            Date.now(),
            this.config.quotaReadGapMs + 60_000,
          );
        } catch (error) {
          // An expired login would fail every read; a login stop runs the host login check, which renews it.
          if (error instanceof LoginError)
            this.loginStop(provider, "login expired");
          else this.failRead(provider, error);
          return;
        }
        // The first condition to name a stop keeps its reason.
        const stops = new Map<string | undefined, string>();
        try {
          const input = {
            provider,
            reading: usage,
            models: modelsForProvider(this.config, provider),
          };
          for (const condition of this.conditions)
            for (const stop of condition(input))
              if (!stops.has(stop.model)) stops.set(stop.model, stop.reason);
        } catch (error) {
          // A throwing or invalid stop module (its name is in the message) is a failed read.
          this.failRead(provider, error);
          return;
        }
        this.values.set(provider, usage);
        this.unverifiedSince.delete(provider);
        const wide = this.disabled.get(provider);
        // A failed-read stop is replaced by whatever the checks say now, so a real stop fires onStop.
        if (
          wide !== undefined &&
          !this.loginStopped.has(provider) && // a login lost while this read was pending stays stopped
          (!stops.has(undefined) || this.unverified.has(provider))
        ) {
          this.disabled.delete(provider);
          if (!stops.has(undefined))
            console.log(`[quota] ${provider} stop lifted (was: ${wide})`);
        }
        this.unverified.delete(provider);
        const models = this.disabledModels.get(provider);
        for (const [model, was] of models ?? [])
          if (!stops.has(model)) {
            models!.delete(model);
            console.log(
              `[quota] ${provider} (${model}) stop lifted (was: ${was})`,
            );
          }
        for (const [model, reason] of stops)
          if (model === undefined) this.disable(provider, reason);
          else this.disableModel(provider, model, reason);
      }),
    ).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  stop(): void {
    this.interrupted = true;
    for (const provider of providers)
      this.onStop?.(provider, undefined, "runner interrupted");
  }
}
