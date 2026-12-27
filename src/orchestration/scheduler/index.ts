// Owns the clock, reservations, when to wake and what fits in the time left. Leaves what a stage does to other files.
import { providerAdapters } from "../../adapters/providers/index.ts";
import { setTimeout as sleep } from "node:timers/promises";
import {
  modelList,
  modelsForProvider,
  type Defaults,
  type Provider,
  type Role,
} from "../../domain/config/index.ts";
import { labels, type Issue } from "../../domain/issues/index.ts";
import { weeklyLeft } from "../../domain/quota/index.ts";

// Points above the sleep thresholds a provider must still have for a finder stage.
const SPARE_MARGIN = 30;
import type { Ranker } from "../../domain/rankers/index.ts";
import type { LimitSignal } from "../../adapters/providers/index.ts";
import { type Quotas } from "../../domain/quota/index.ts";
import { type SleepCondition } from "../../domain/quota/index.ts";

const SLACK_MS = 60_000;
const RECHECK_MS = 30 * 60_000;
export const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);

// Local time of day, with the local month and day when `ms` is a day or more after `now`.
export function localWhen(ms: number, now: number): string {
  if (ms - now < 86_400_000) return clock(ms);
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock(ms)}`;
}

// Time as the run loop sees it; tests swap it for one that moves only when waited on.
export interface Clock {
  now(): number;
  wait(ms: number, signal?: AbortSignal): Promise<void>;
}
export const realClock: Clock = {
  now: () => Date.now(),
  wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}),
};

// A provider held for one stage, from pick until release(); a quota sleep aborts `signal`.
export interface Reservation {
  provider: Provider;
  model: string;
  signal: AbortSignal;
  release(): void;
}

export interface SchedulerOptions {
  config: Defaults;
  quotas: Quotas;
  ranker?: Ranker;
  clock?: Clock;
}

// What the run loop asks: may this issue start, which provider does a stage get, when to try again.
export class Scheduler {
  config: Defaults;
  ranker?: Ranker;
  clock: Clock;
  private held = new Map<Reservation, AbortController>();
  // Sleeps from a provider refusing a session, kept until its reset; fed to the quotas as a sleep condition.
  private limits: {
    provider: Provider;
    model?: string;
    until: number;
    reason: string;
  }[] = [];
  private limitCondition: SleepCondition = ({ provider, models }) => {
    const now = this.clock.now();
    this.limits = this.limits.filter((l) => l.until > now);
    return this.limits.flatMap((l) =>
      l.provider !== provider || (l.model && !models.includes(l.model))
        ? []
        : [{ model: l.model, reason: l.reason }],
    );
  };
  private current!: Quotas;
  constructor({ config, quotas, ranker, clock }: SchedulerOptions) {
    this.config = config;
    this.ranker = ranker;
    this.clock = clock ?? { ...realClock };
    this.quotas = quotas;
  }
  get quotas(): Quotas {
    return this.current;
  }
  set quotas(quotas: Quotas) {
    this.current = quotas;
    quotas.onSleep = (provider, model, reason) => {
      for (const [held, controller] of this.held)
        if (
          held.provider === provider &&
          (model === undefined || held.model === model)
        )
          controller.abort(new Error(reason));
    };
  }
  // A provider refused a stage for its own usage limit: put it to sleep (or the model) until the reset, 30 min when none given.
  limitStop(provider: Provider, model: string, signal: LimitSignal): void {
    const now = this.clock.now();
    const until =
      signal.resetsAt && signal.resetsAt > now
        ? signal.resetsAt
        : now + RECHECK_MS;
    const scope = providerAdapters[provider].limitModel(signal.type, model);
    const reason = `${provider} usage limit reached${signal.type ? ` (${signal.type})` : ""}, held until ${clock(until)}`;
    this.limits.push({ provider, model: scope, until, reason });
    if (!this.quotas.conditions.includes(this.limitCondition))
      this.quotas.conditions.push(this.limitCondition);
    if (scope) this.quotas.putModelToSleep(provider, scope, reason);
    else this.quotas.putToSleep(provider, reason);
  }
  // Reservations of a provider, across roles.
  running(provider: Provider): number {
    return [...this.held.keys()].filter((r) => r.provider === provider).length;
  }
  // The `parallel-safe` rule: an issue without the label runs alone and blocks other starts.
  // Issue numbers the validated plan marked parallel-safe; they count like the label.
  planParallel = new Set<number>();
  admit(issue: Issue, running: Issue[]): boolean {
    const safe = (item: Issue) =>
      labels(item).includes(this.config.parallelLabel) ||
      this.planParallel.has(item.number);
    return (
      running.length < this.config.maxParallelIssues &&
      (!running.length || (safe(issue) && running.every(safe)))
    );
  }
  pick(
    role: Role,
    issue: Issue,
    job?: { implementer?: Provider },
  ): Reservation | undefined {
    const model = (name: Provider) => this.modelFor(role, name)!;
    const usable = (name: Provider) =>
      this.config.providers.includes(name) &&
      this.modelFor(role, name) !== undefined;
    let provider: Provider | undefined;
    const sticky = job?.implementer;
    if (sticky && role === "implementation" && usable(sticky))
      provider = sticky;
    else provider = this.ranked(role)[0];
    return provider && this.reserve(provider, model(provider));
  }
  // Spare quota: like pick, but only a provider with SPARE_MARGIN points left above its sleep thresholds, so a finder never takes the quota the next issue or review needs.
  pickSpare(role: Role, issue: Issue): Reservation | undefined {
    const reservation = this.pick(role, issue);
    if (!reservation) return undefined;
    const reading = this.quotas.reading(reservation.provider);
    const sleepAt = this.config.sleepAt[reservation.provider];
    const spare =
      !!reading &&
      (reading.fiveHour?.remainingPercent ?? 100) >=
        sleepAt.fiveHour + SPARE_MARGIN &&
      weeklyLeft(reading, reservation.model, reservation.provider) >=
        sleepAt.weekly + SPARE_MARGIN;
    if (!spare) reservation.release();
    return spare ? reservation : undefined;
  }
  reserve(provider: Provider, model: string): Reservation {
    const controller = new AbortController();
    const reservation: Reservation = {
      provider,
      model,
      signal: controller.signal,
      release: () => void this.held.delete(reservation),
    };
    this.held.set(reservation, controller);
    return reservation;
  }
  // The sleep rule: only with nothing busy and a stage held by quota; `busy` counts slots plus landing.
  sleepPlan(
    busy: number,
    heldByQuota: boolean,
  ): { at: number; detail: string } | undefined {
    return busy || !heldByQuota ? undefined : this.wakePlan();
  }
  // When to try again once nothing can start (ms epoch), or none when nothing is sleeping.
  wakeAt(): number | undefined {
    return this.wakePlan()?.at;
  }
  // The earliest reset of any sleeping window plus slack, capped at a fixed recheck; `detail` is for the log.
  wakePlan(): { at: number; detail: string } | undefined {
    const now = this.clock.now();
    const recheck = now + RECHECK_MS;
    const q = this.quotas;
    const parts: string[] = [];
    let earliest = Infinity;
    const note = (provider: Provider, model: string | undefined) => {
      const providerSleeps = q.sleeps(provider);
      const sleep = providerSleeps.find((s) => s.model === model);
      const unverified = providerSleeps.some(
        (s) => s.model === undefined && s.kind !== "condition",
      );
      const reading = unverified ? undefined : q.reading(provider);
      const windows = [
        reading?.fiveHour,
        reading?.weekly,
        ...Object.entries(reading?.weeklyByModel ?? {})
          .filter(
            ([label]) =>
              model === undefined ||
              providerAdapters[provider].modelMatches(label, model),
          )
          .map(([, window]) => window),
      ];
      const held = this.limits.filter(
        (l) => l.provider === provider && l.model === model && l.until > now,
      );
      const retry = model === undefined ? q.retryAt(provider) : undefined;
      const resets = retry
        ? [retry - SLACK_MS]
        : held.length
          ? held.map((l) => l.until)
          : windows.flatMap((w) =>
              w?.resetsAt && w.resetsAt * 1000 > now ? [w.resetsAt * 1000] : [],
            );
      const reset = Math.min(...resets);
      earliest = Math.min(earliest, reset);
      const reason =
        unverified && sleep?.kind !== "login"
          ? "usage could not be verified"
          : sleep?.reason;
      parts.push(
        `${provider}${model ? ` (${model})` : ""}: ` +
          (resets.length
            ? `reset ${clock(reset)}`
            : `${reason}, recheck ${clock(recheck)}`),
      );
    };
    for (const provider of this.config.providers) {
      for (const s of q.sleeps(provider)) note(provider, s.model);
    }
    if (!parts.length) return undefined;
    const at = Math.min(earliest + SLACK_MS, recheck);
    return { at, detail: `sleeping until ${clock(at)} (${parts.join("; ")})` };
  }
  // Any refresh (poll, pick-time or wake re-read) restarts the poll interval.
  private refreshedAt?: number;
  async refresh(fresh?: {
    provider: Provider;
    since: number;
  }): Promise<void[]> {
    try {
      return await this.quotas.refresh(fresh);
    } finally {
      this.refreshedAt = this.clock.now();
    }
  }
  // When the run loop should poll next while anything is reserved; none at 0 running.
  nextPollAt(): number | undefined {
    return this.held.size
      ? (this.refreshedAt ?? this.clock.now()) + this.config.pollIntervalMs
      : undefined;
  }
  // A sleep the read finds cancels the reservations it covers (Quotas.onSleep); a failed read cancels nothing.
  async poll(): Promise<void> {
    await this.refresh();
  }
  stop(): void {
    this.quotas.stop();
  }
  // A role's models for a provider, in preference order.
  modelsOf(role: Role, provider: Provider): string[] {
    return modelList(this.config.roles[role].models[provider]);
  }
  // The first model of the list that is not sleeping; none when the provider is sleeping for the role.
  modelFor(role: Role, provider: Provider): string | undefined {
    return this.modelsOf(role, provider).find((model) =>
      this.quotas.available(provider, model),
    );
  }
  available(provider: Provider, role: Role): boolean {
    return this.modelFor(role, provider) !== undefined;
  }
  anyAvailable(): boolean {
    return this.config.providers.some((name) =>
      modelsForProvider(this.config, name).some((model) =>
        this.quotas.available(name, model),
      ),
    );
  }
  // Runs one stage under its reservation, after a fresh read; the run loop polls while it runs.
  async run<T>(
    reservation: Reservation,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    await this.refresh();
    reservation.signal.throwIfAborted();
    return action(reservation.signal);
  }
  private ranked(role: Role): Provider[] {
    const candidates = this.config.providers.flatMap((provider) => {
      const model = this.modelFor(role, provider);
      const reading = this.quotas.reading(provider);
      return reading && model !== undefined
        ? [{ provider, model, reading, running: this.running(provider) }]
        : [];
    });
    return candidates.length < 2
      ? candidates.map((c) => c.provider)
      : // Without a ranker, configured provider order stands.
        (this.ranker?.({ candidates }) ?? candidates.map((c) => c.provider));
  }
}
export * from "./fill-pass.ts";
