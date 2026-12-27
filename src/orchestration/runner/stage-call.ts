// Owns one stage call under a reservation: the machine slot, the login renewals around it, the deadline check, the stage's timing record, and putting the provider to sleep when its login or limit fails. Leaves the stage itself to stage/, the renewal and the limit sleep to logins.ts, and choosing the stage and reading its result to issue.ts and the finders.
import type { Provider, Role } from "../../domain/config/index.ts";
import { HostError, type Prompt } from "../../infrastructure/utils/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import type { Reservation, Scheduler } from "../scheduler/index.ts";
import {
  FINDER_MINUTES,
  StageCancelled,
  StageFailure,
  type StageResult,
  type StageRunner,
} from "../stage/index.ts";
import type { Timing } from "../../domain/timing/index.ts";
import { failed, renew, renewBeforeStage, type Renewals } from "./logins.ts";

// What a stage call uses of the run.
export interface StageCallDeps {
  stageTimeoutMinutes: number;
  scheduler: Scheduler;
  stages: StageRunner;
  timing?: Timing;
  // Aborted on interrupt.
  stopping: AbortSignal;
  /** Takes a machine session slot; none given, a stage takes none. */
  acquireSlot?: (what: string, signal?: AbortSignal) => Promise<() => void>;
  /** Waits for the forge and the disk; false when the wait was cut short. */
  waitUntilReady(signal: AbortSignal): Promise<boolean>;
  pastDeadlineIn(minutes: number): boolean;
}

export class StageCalls {
  private deps: StageCallDeps;
  // Per provider: the renewal in flight and how many have succeeded, so parallel stages share one renewal.
  private renewals: Renewals = new Map();
  // Per job, what ends the stage span last run once its outcome is known.
  private ends = new Map<number, (outcome: string, reason?: string) => void>();
  constructor(deps: StageCallDeps) {
    this.deps = deps;
  }
  // Closes the timing record of the job's last stage, once its caller knows how it ended.
  end(job: Job, outcome: string, reason?: string) {
    this.ends.get(job.number)?.(outcome, reason);
    this.ends.delete(job.number);
  }
  // Runs one stage under the caller's reservation; a failure puts the provider to sleep for its limit or refreshes quota.
  async run(
    job: Job,
    provider: Provider,
    role: Role,
    prompt: Prompt,
    reservation: Reservation,
    resumed = false,
    finder = false,
    repo?: string,
  ): Promise<StageResult> {
    // The machine slot comes first, so the wait is outside the timing span, the deadline check and the login renewal.
    const release = await this.deps.acquireSlot?.(
      finder ? `finder ${role}` : `#${job.number} ${role}`,
      this.deps.stopping,
    );
    try {
      return await this.runInSlot(
        job,
        provider,
        role,
        prompt,
        reservation,
        resumed,
        finder,
        repo,
      );
    } finally {
      release?.();
    }
  }
  private async runInSlot(
    job: Job,
    provider: Provider,
    role: Role,
    prompt: Prompt,
    reservation: Reservation,
    resumed: boolean,
    finder: boolean,
    repo?: string,
  ): Promise<StageResult> {
    const { scheduler, stageTimeoutMinutes } = this.deps;
    let renewed = false;
    // A Claude renewal that fails still lets the stage start; a failed Codex one puts Codex to sleep.
    if (
      !(await renewBeforeStage(this.renewals, provider, stageTimeoutMinutes)) &&
      providerAdapters[provider].failedRenewalStops
    ) {
      scheduler.quotas.loginSleep(provider, "login renewal failed");
      throw await failed(
        scheduler,
        new StageFailure("Codex login renewal failed"),
        provider,
        reservation,
      );
    }
    while (true) {
      const seen = this.renewals.get(provider)?.generation ?? 0;
      // On the quota readers' clock, which is not the run's clock.
      let started: number | undefined;
      try {
        return await scheduler.run(reservation, async (signal) => {
          if (!(await this.deps.waitUntilReady(signal)))
            throw new StageCancelled();
          if (
            this.deps.stopping.aborted ||
            this.deps.pastDeadlineIn(
              finder ? FINDER_MINUTES : stageTimeoutMinutes,
            )
          )
            throw new StageCancelled();
          signal.throwIfAborted();
          const timing = this.deps.timing;
          const end = timing?.span("stage", job.number, {
            role,
            provider,
            model: reservation.model,
            reviewRound: job.reviewRounds + (role === "review" ? 1 : 0),
            ...(job.mergeFix && {
              mergeFixRound: job.mergeFixRounds,
              trigger: job.mergeFix.trigger,
            }),
          });
          try {
            started = scheduler.quotas.now();
            const result = await this.deps.stages.run({
              job,
              provider,
              model: reservation.model,
              role,
              prompt,
              signal,
              resumed,
              ...(finder && { finder }),
              ...(repo && { repo }),
            });
            // The outcome is known once the caller has read the result.
            if (end)
              this.ends.set(job.number, (outcome, reason) =>
                end({ outcome, reason, ...result.usage }),
              );
            return result;
          } catch (error) {
            const reason = (error as Error).message.slice(0, 300);
            const usage = (error as StageFailure).usage;
            // A cancel, a refusal or a failed login is known here; no attention is set for them.
            const known =
              error instanceof StageCancelled
                ? "cancelled"
                : error instanceof StageFailure && error.limit
                  ? "limited"
                  : error instanceof StageFailure && error.login
                    ? "login-failed"
                    : undefined;
            if (known) end?.({ outcome: known, reason, ...usage });
            // Any other failure is ended by the caller, who knows whether it retries, goes offline, hands over or needs attention.
            else if (end)
              this.ends.set(job.number, (outcome, why) =>
                end({ outcome, reason: why ?? reason, ...usage }),
              );
            throw error;
          }
        });
      } catch (error) {
        if (error instanceof StageCancelled || error instanceof HostError)
          throw error;
        // A failed login gets one renewal and one retry, free of the failure budget; a failed renewal or a second failure puts the provider to sleep.
        if ((error as StageFailure).login && !reservation.signal.aborted) {
          if (!renewed && (await renew(this.renewals, provider, seen))) {
            renewed = true;
            continue;
          }
          const why = await providerAdapters[provider]
            .stopCase()
            .catch(() => undefined);
          scheduler.quotas.loginSleep(
            provider,
            why?.why ?? "login expired",
            why?.signIn ?? true,
          );
        }
        throw await failed(scheduler, error, provider, reservation, started);
      }
    }
  }
}
