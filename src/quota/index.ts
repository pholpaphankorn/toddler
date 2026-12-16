// Owns the Quotas class, the run-time stop state per provider and model; leaves stop conditions to engine.ts and reading providers to reading.ts.
import { modelsForProvider } from "../config/index.ts";
import { providers, type Defaults, type Provider } from "../config/index.ts";
import { providerAdapters } from "../providers/index.ts";
import {
  LoginError,
  RateLimitedError,
  ScopeError,
} from "../providers/index.ts";
import { loginMode } from "../machine.ts";
import {
  allowedCondition,
  thresholdCondition,
  validateUsage,
  type StopCondition,
} from "./engine.ts";
import { HOUR_MS, readUsage, type ReadUsage, type Reading } from "./reading.ts";
export { weeklyLeft } from "./reading.ts";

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
  loginStop(provider: Provider, why: string, askSignIn = true): void {
    if (this.loginStopped.has(provider)) return;
    const entry = providerAdapters[provider].signIn;
    // Server-mode Claude has no sign-in command: the fix is the operator's setup token.
    const server = provider === "claude" && loginMode() === "server";
    const command =
      entry.stopCommand?.() ?? [entry.command, ...entry.login].join(" ");
    this.loginStopped.set(provider, command);
    this.loginCheckedAt.set(provider, this.now());
    const reason = !askSignIn
      ? why
      : server
        ? `${why}; ${command}`
        : `${why}; run ${command}`;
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
            this.loginStop(
              provider,
              error.stop?.why ?? "login expired",
              error.stop?.signIn ?? true,
            );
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
export * from "./engine.ts";
export * from "./reading.ts";
