// Owns one stage call under a reservation: the machine slot, the login renewals around it, the deadline check, the stage's timing record, and putting the provider to sleep when its login fails. Leaves the stage itself to stage/, the renewal and the limit sleep to logins.ts, and choosing the stage and reading its result to its callers.
import { providerAdapters } from "../../../adapters/providers/index.ts";
import type { Role } from "../../../domain/config/index.ts";
import type { Job } from "../../../domain/jobs/index.ts";
import { HostError, type Prompt } from "../../../infrastructure/utils/index.ts";
import type { Reservation, Scheduler } from "../../scheduler/index.ts";
import {
  FINDER_MINUTES,
  StageCancelled,
  StageFailure,
  type StageResult,
  type StageRunner,
} from "../../stage/index.ts";
import type { Control } from "../control/index.ts";
import type { Project } from "../project/index.ts";
import type { Workspace } from "../workspace/index.ts";
import { failed, renew, renewBeforeStage, type Renewals } from "./logins.ts";

export interface StageCall {
  job: Job;
  role: Role;
  prompt: Prompt;
  // The provider and model the stage runs on. The caller still releases it.
  reservation: Reservation;
  // First stage of a job a dead run left mid-stage: git operations it left half-done are aborted first.
  resumed?: boolean;
  // A finder session, which gets a finder's time instead of a stage's.
  finder?: boolean;
  // A finder session on this scratch repository instead of the project: red-team only.
  repo?: string;
}

export function createStageCalls({
  project: { config, timing },
  control,
  workspace,
  scheduler,
  stages,
  acquireSlot,
}: {
  project: Project;
  control: Control;
  workspace: Workspace;
  scheduler: Scheduler;
  stages: StageRunner;
  acquireSlot?: (what: string, signal?: AbortSignal) => Promise<() => void>;
}) {
  const { stageTimeoutMinutes } = config;
  // Per provider: the renewal in flight and how many have succeeded, so parallel stages share one renewal.
  const renewals: Renewals = new Map();
  // Per job, what ends the stage span last run once its outcome is known.
  const ends = new Map<number, (outcome: string, reason?: string) => void>();

  // Runs one stage under the caller's reservation; a failure puts the provider to sleep for its limit or refreshes quota.
  async function stage(call: StageCall): Promise<StageResult> {
    const { job, role, finder } = call;
    // The machine slot comes first, so the wait is outside the timing span, the deadline check and the login renewal.
    const release = await acquireSlot?.(
      finder ? `finder ${role}` : `#${job.number} ${role}`,
      control.stopping,
    );
    try {
      return await stageInSlot(call);
    } finally {
      release?.();
    }
  }
  async function stageInSlot(call: StageCall): Promise<StageResult> {
    const {
      job,
      role,
      prompt,
      reservation,
      resumed = false,
      finder,
      repo,
    } = call;
    const { provider } = reservation;
    let renewed = false;
    // A Claude renewal that fails still lets the stage start; a failed Codex one puts Codex to sleep.
    if (
      !(await renewBeforeStage(renewals, provider, stageTimeoutMinutes)) &&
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
      const seen = renewals.get(provider)?.generation ?? 0;
      // On the quota readers' clock, which is not the run's clock.
      let started: number | undefined;
      try {
        return await scheduler.run(reservation, async (signal) => {
          if (!(await workspace.ready(signal))) throw new StageCancelled();
          if (
            control.stopped ||
            !control.fits(finder ? FINDER_MINUTES : stageTimeoutMinutes)
          )
            throw new StageCancelled();
          signal.throwIfAborted();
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
            const result = await stages.run({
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
              ends.set(job.number, (outcome, reason) =>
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
              ends.set(job.number, (outcome, why) =>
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
          if (!renewed && (await renew(renewals, provider, seen))) {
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

  return {
    stage,
    endStage(job: Job, outcome: string, reason?: string): void {
      ends.get(job.number)?.(outcome, reason);
      ends.delete(job.number);
    },
  };
}
