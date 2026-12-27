// Owns the Quotas class, the run-time sleep state per provider and model; leaves sleep conditions to engine.ts and reading providers to reading.ts.
import { modelsForProvider } from "../config/index.ts";
import { providers, type Defaults, type Provider } from "../config/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import {
  LoginError,
  RateLimitedError,
  ScopeError,
} from "../../adapters/providers/index.ts";
import {
  allowedCondition,
  thresholdCondition,
  validateUsage,
  type SleepCondition,
} from "./engine.ts";
import { HOUR_MS, readUsage, type ReadUsage, type Reading } from "./reading.ts";
export { weeklyLeft } from "./reading.ts";

export interface ProviderSleep {
  model?: string;
  reason: string;
  // "unverified" is a failed read, "login" a lost login (lifts once the host login check passes).
  kind: "condition" | "unverified" | "login";
}
export class Quotas {
  config: Defaults;
  read: ReadUsage;
  // Sleeps, keyed by provider (+ model); a fresh reading recomputes them and lifts the ones no condition returns.
  private disabled = new Map<Provider, string>();
  private disabledModels = new Map<Provider, Map<string, string>>();
  // Providers sleeping for a lost login, with the command that signs in again; lifted by a passing host login check.
  private loginSleeping = new Map<Provider, string>();
  private loginCheckedAt = new Map<Provider, number>();
  // The host login check; tests give a fake.
  checkLogin: (provider: Provider) => Promise<void> = (provider) =>
    providerAdapters[provider].checkLogin();
  // Providers whose current provider-wide sleep is a failed read; a good read replaces it.
  private unverified = new Set<Provider>();
  // Reads that keep failing: since when, and when `unverified since` was last logged.
  private unverifiedSince = new Map<Provider, { at: number; logged: number }>();
  // 429 holds: no read of the provider before this time.
  private rateLimitedUntil = new Map<Provider, number>();
  // Stage-stream readings, for a login the usage endpoint refuses.
  stream?: { reading(provider: Provider): Promise<Reading | undefined> };
  now: () => number = Date.now;
  // Run-level interrupt: starts nothing new, outside the sleep map, never lifts.
  interrupted = false;
  // Told of every sleep; the scheduler aborts the reservations it covers.
  onSleep?: (
    provider: Provider,
    model: string | undefined,
    reason: string,
  ) => void;
  private values = new Map<Provider, Reading>();
  refreshing: Promise<void[]> | null = null;
  conditions: SleepCondition[];
  constructor(
    config: Defaults,
    read: ReadUsage = readUsage,
    conditions: SleepCondition[] = [],
  ) {
    this.config = config;
    this.read = read;
    this.conditions = [
      allowedCondition(),
      thresholdCondition(config.sleepAt),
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
  // Providers with a reading, a provider-wide sleep or a per-model sleep, in the order they first got one.
  providers(of: "reading" | "sleeping" | "modelSleeping"): Provider[] {
    return [
      ...(of === "reading"
        ? this.values
        : of === "sleeping"
          ? this.disabled
          : this.disabledModels
      ).keys(),
    ];
  }
  // Current sleeps: the provider-wide one first (no model), then per-model ones.
  sleeps(provider: Provider): ProviderSleep[] {
    const wide = this.disabled.get(provider);
    return [
      ...(wide === undefined
        ? []
        : [
            {
              reason: wide,
              kind: this.loginSleeping.has(provider)
                ? ("login" as const)
                : this.unverified.has(provider)
                  ? ("unverified" as const)
                  : ("condition" as const),
            },
          ]),
      ...[...(this.disabledModels.get(provider) ?? [])].map(
        ([model, reason]) => ({ model, reason, kind: "condition" as const }),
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
  putToSleep(provider: Provider, reason: string, cancel = true): void {
    if (this.disabled.has(provider)) return;
    this.disabled.set(provider, reason);
    console.log(`[quota] ${provider} sleeping: ${reason}`);
    if (cancel) this.onSleep?.(provider, undefined, reason);
  }
  // Providers sleeping for a lost login, with their sign-in command.
  loginSleeps(): { provider: Provider; command: string }[] {
    return [...this.loginSleeping].map(([provider, command]) => ({
      provider,
      command,
    }));
  }
  // Puts the provider to sleep until a host login check passes; `why` says what was seen ("login expired", "no login").
  loginSleep(provider: Provider, why: string, askSignIn = true): void {
    if (this.loginSleeping.has(provider)) return;
    const adapter = providerAdapters[provider];
    const entry = adapter.signIn;
    const command =
      entry.stopCommand() ?? [entry.command, ...entry.login].join(" ");
    this.loginSleeping.set(provider, command);
    this.loginCheckedAt.set(provider, this.now());
    const reason = !askSignIn
      ? why
      : `${why}; ${adapter.signInVerb()}${command}`;
    console.log(`[login] ${provider} sleeping: ${reason}`);
    // Replaces any earlier sleep (a quota hold, a failed read): the login is what matters now.
    this.disabled.delete(provider);
    this.unverified.delete(provider);
    this.putToSleep(provider, reason);
  }
  putModelToSleep(provider: Provider, model: string, reason: string): void {
    const models = this.disabledModels.get(provider) ?? new Map();
    if (models.has(model)) return;
    models.set(model, reason);
    this.disabledModels.set(provider, models);
    console.log(`[quota] ${provider} (${model}) sleeping: ${reason}`);
    this.onSleep?.(provider, model, reason);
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
      // Replaces an earlier failed-read sleep, so the message says why.
      if (this.unverified.has(provider)) this.disabled.delete(provider);
      if (!this.disabled.has(provider)) this.unverified.add(provider);
      this.putToSleep(
        provider,
        `rate limited reading subscription usage, retrying at ${new Date(now + error.retryAfterMs).toTimeString().slice(0, 5)}`,
        false,
      );
      return;
    }
    if (!this.disabled.has(provider)) this.unverified.add(provider);
    this.putToSleep(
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
        if (this.loginSleeping.has(provider)) {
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
          this.loginSleeping.delete(provider);
          this.disabled.delete(provider);
          console.log(`[login] ${provider} woke`);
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
          // An expired login would fail every read; a login sleep runs the host login check, which renews it.
          if (error instanceof LoginError)
            this.loginSleep(
              provider,
              error.stop?.why ?? "login expired",
              error.stop?.signIn ?? true,
            );
          else this.failRead(provider, error);
          return;
        }
        // The first condition to name a sleep keeps its reason.
        const sleeping = new Map<string | undefined, string>();
        try {
          const input = {
            provider,
            reading: usage,
            models: modelsForProvider(this.config, provider),
          };
          for (const condition of this.conditions)
            for (const sleep of condition(input))
              if (!sleeping.has(sleep.model))
                sleeping.set(sleep.model, sleep.reason);
        } catch (error) {
          // A throwing or invalid sleep condition module (its name is in the message) is a failed read.
          this.failRead(provider, error);
          return;
        }
        this.values.set(provider, usage);
        this.unverifiedSince.delete(provider);
        const wide = this.disabled.get(provider);
        // A failed-read sleep is replaced by whatever the checks say now, so a real sleep fires onSleep.
        if (
          wide !== undefined &&
          !this.loginSleeping.has(provider) && // a login lost while this read was pending stays sleeping
          (!sleeping.has(undefined) || this.unverified.has(provider))
        ) {
          this.disabled.delete(provider);
          if (!sleeping.has(undefined))
            console.log(`[quota] ${provider} woke (was: ${wide})`);
        }
        this.unverified.delete(provider);
        const models = this.disabledModels.get(provider);
        for (const [model, was] of models ?? [])
          if (!sleeping.has(model)) {
            models!.delete(model);
            console.log(`[quota] ${provider} (${model}) woke (was: ${was})`);
          }
        for (const [model, reason] of sleeping)
          if (model === undefined) this.putToSleep(provider, reason);
          else this.putModelToSleep(provider, model, reason);
      }),
    ).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  stop(): void {
    this.interrupted = true;
    for (const provider of providers)
      this.onSleep?.(provider, undefined, "runner interrupted");
  }
}
export * from "./engine.ts";
export * from "./reading.ts";
export * from "./stream-quota.ts";
