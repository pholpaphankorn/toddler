// Owns the implement-review loop: reading its queue, choosing what starts, starting it, working an issue, landing it, and the attention handling around both, with the record these share. Leaves the run loop to loop.ts, one issue's pipeline to issue.ts, candidate selection to candidates.ts and the finder loops to finders/.
import { classifyForgeError } from "../../adapters/forge/index.ts";
import type { Base } from "../../adapters/tracker/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import {
  AttentionError,
  type Job,
  type JobStore,
} from "../../domain/jobs/index.ts";
import { attentionSummary } from "../../domain/outcome/index.ts";
import { RankingError } from "../../domain/rankers/index.ts";
import type { Timing } from "../../domain/timing/index.ts";
import { HostError, type Command } from "../../infrastructure/utils/index.ts";
import { FINDER_ISSUE, type Finders } from "../finders/index.ts";
import type { Landing, LandingEvent } from "../landing/index.ts";
import type { PlanningGate } from "../planning/index.ts";
import {
  fillPass,
  type Clock,
  type Fill,
  type Reservation,
  type Scheduler,
} from "../scheduler/index.ts";
import { StageFailure } from "../stage/index.ts";
import { BudgetStopped } from "./budget.ts";
import { FillReadFailed, type Outage } from "./outage.ts";
import { busyCount, type Slots } from "./slots.ts";
import { interrupted, pastDeadline, type Stop } from "./stop.ts";
import { bestEffort } from "./sweep.ts";

type Track = (promise: Promise<void>) => void;

// What the loop remembers about its issues during a run.
export interface IssueLoop {
  // When the run started; attention set since then waits for the next run.
  started: string;
  // Issues this run has already taken up, so their failure budget resets once per run.
  retried: Set<number>;
  // hasRequest answers, asked once per issue per run.
  requested: Map<number, boolean | undefined>;
  // Whether a ready issue or waiting job got no provider; only then is a sleep worth it.
  heldByQuota: boolean;
  // Issues the last pass held back for quota.
  heldIssues: number[];
  // Open quota-wait spans, one per issue held back for quota.
  quotaSpans: Map<number, () => void>;
}
export const createIssueLoop = (): IssueLoop => ({
  started: new Date().toISOString(),
  retried: new Set(),
  requested: new Map(),
  heldByQuota: false,
  heldIssues: [],
  quotaSpans: new Map(),
});

export interface ReadQueueDeps {
  planning: Pick<PlanningGate, "enabled" | "checkFormat">;
  scheduler: Pick<Scheduler, "refresh">;
  loop: IssueLoop;
  readFrom(base: Base): Promise<void>;
  candidates(): Promise<Issue[]>;
}
// Reads everything a choice needs, on the base given: the issues that may start now, with quota read afresh.
export async function readQueue(
  deps: ReadQueueDeps,
  base: Base,
): Promise<Issue[]> {
  await deps.readFrom(base);
  if (!deps.planning.enabled)
    try {
      await deps.planning.checkFormat(undefined);
    } catch (error) {
      if (error instanceof FillReadFailed) throw error;
      console.error(`[format] ${(error as Error).message}`);
    }
  await deps.scheduler.refresh();
  deps.loop.heldByQuota = false;
  return await deps.candidates();
}

// What starts now. Every start holds a live reservation, so whoever chose must start at once, with no wait in between.
export interface Picks extends Pick<Fill, "starts" | "landing"> {
  // Work is ready but waits: for a slot, for quota or for the next run.
  waiting: boolean;
}
export interface ChooseDeps {
  scheduler: Scheduler;
  store: JobStore;
  slots: Slots;
  finders: Pick<Finders, "busy">;
  loop: IssueLoop;
  stop: Stop;
  clock: Clock;
  stageTimeoutMinutes: number;
  timing?: Timing;
}
// Never awaits. It reserves as it goes; a failing ranker, or a deadline too close for a stage, releases what was taken.
export function choose(deps: ChooseDeps, issues: Issue[]): Picks {
  const { slots, loop } = deps;
  const pass = fillPass(deps.scheduler, issues, deps.store.state.jobs, [
    ...[...slots.working.values()].map((slot) => slot.issue),
    // A running finder holds a slot and, without the parallel-safe label, runs alone.
    ...(deps.finders.busy ? [FINDER_ISSUE] : []),
  ]);
  loop.heldByQuota = pass.heldByQuota;
  loop.heldIssues = pass.waits
    .filter((wait) => wait.reason.kind === "quota")
    .map((wait) => wait.issue.number);
  syncQuotaSpans(deps);
  // Between the finder's length and the stage timeout only a finder still fits: ready work waits for the next run.
  if (pastDeadline(deps.stop, deps.clock.now(), deps.stageTimeoutMinutes)) {
    for (const { reservation } of pass.starts) reservation.release();
    return {
      starts: [],
      landing: [],
      waiting: !!(
        pass.starts.length ||
        pass.waits.length ||
        pass.landing.length
      ),
    };
  }
  return {
    starts: pass.starts,
    landing: pass.landing,
    waiting: !!pass.waits.length,
  };
}

// Opens a quota wait for each newly held issue and closes it once the issue is no longer held.
function syncQuotaSpans(deps: ChooseDeps): void {
  const { timing, loop } = deps;
  if (!timing) return;
  const held = new Set(loop.heldIssues);
  for (const [number, end] of loop.quotaSpans)
    if (!held.has(number)) {
      end();
      loop.quotaSpans.delete(number);
    }
  for (const number of held)
    if (!loop.quotaSpans.has(number))
      loop.quotaSpans.set(
        number,
        timing.span("wait", number, {
          kind: "quota",
          reason:
            deps.scheduler.sleepPlan(
              busyCount(deps.slots, deps.finders.busy),
              true,
            )?.detail ?? "quota hold",
        }),
      );
}

export interface StartDeps {
  slots: Slots;
  store: JobStore;
  stop: Stop;
  finished(number: number): boolean;
  work(
    issue: Issue,
    baseBranch: string,
    baseRef: string,
    first: Reservation,
  ): Promise<void>;
  land(issue: Issue): Promise<LandingEvent>;
}
// Starts what was chosen, in the background: approved and resumed landing jobs go to landing, others take free slots.
// True when the loop is idle: nothing started, waiting, working or landing, so a finder may start.
export function start(
  deps: StartDeps,
  picks: Picks,
  base: Base,
  baseSha: string,
  track: Track,
): boolean {
  const { slots } = deps;
  const land = (issue: Issue) => track(deps.land(issue).then(() => {}));
  for (const issue of picks.landing) land(issue);
  for (const { issue, reservation } of picks.starts) {
    slots.working.set(issue.number, { issue, provider: reservation.provider });
    track(
      deps
        .work(issue, base.branch, baseSha, reservation)
        .then(() => {
          // After an interrupt or fault, nothing new starts, landing included.
          if (
            !interrupted(deps.stop) &&
            deps.store.state.jobs[issue.number]?.status === "approved" &&
            !deps.finished(issue.number)
          )
            land(issue);
        })
        .finally(() => {
          slots.working.delete(issue.number);
          slots.workEnded++;
        }),
    );
  }
  return (
    !picks.starts.length &&
    !picks.waiting &&
    !picks.landing.length &&
    !slots.working.size &&
    !slots.landing.size
  );
}

export interface WorkDeps {
  // One run of the issue's pipeline.
  workOnce(
    issue: Issue,
    baseBranch: string,
    baseRef?: string,
    first?: Reservation,
  ): Promise<void>;
  diskFailure(error: unknown): Promise<boolean>;
  recoverDisk(error: unknown): Promise<boolean>;
}
export async function work(
  deps: WorkDeps,
  issue: Issue,
  baseBranch: string,
  baseRef?: string,
  // The reservation made for the first stage; released when unused.
  first?: Reservation,
): Promise<void> {
  try {
    await deps.workOnce(issue, baseBranch, baseRef, first);
  } catch (error) {
    if (!(await deps.diskFailure(error))) throw error;
    first?.release();
    if (await deps.recoverDisk(error))
      await work(deps, issue, baseBranch, baseRef);
  }
}

export interface LandDeps {
  store: JobStore;
  slots: Slots;
  stop: Stop;
  clock: Clock;
  landing: Pick<Landing, "land">;
  attend(issue: Issue, job: Job, action: () => Promise<void>): Promise<void>;
  diskFailure(error: unknown): Promise<boolean>;
  recoverDisk(error: unknown): Promise<boolean>;
}
// Landing only throws; the attention handling is ours. Undefined when the run was interrupted.
export async function land(
  deps: LandDeps,
  issue: Issue,
): Promise<LandingEvent> {
  const { store, slots, stop, clock } = deps;
  const job = store.state.jobs[issue.number];
  slots.landing.add(issue.number);
  let event: LandingEvent = "attention";
  // Past the --for deadline a landing stops waiting; its job keeps its status for the next run to resume.
  const ended = new AbortController();
  const deadlineHit = new AbortController();
  if (stop.deadline !== undefined) {
    clock.wait(Math.max(0, stop.deadline - clock.now()), ended.signal).then(
      () => {
        if (!ended.signal.aborted) deadlineHit.abort();
      },
      () => {},
    );
  }
  const signal = AbortSignal.any([stop.stopping.signal, deadlineHit.signal]);
  try {
    for (;;) {
      try {
        await deps.attend(issue, job, async () => {
          event = await deps.landing.land(issue, signal);
        });
        break;
      } catch (error) {
        if (!(await deps.diskFailure(error))) throw error;
        if (!(await deps.recoverDisk(error))) return undefined;
      }
    }
    return event;
  } finally {
    ended.abort();
    slots.landing.delete(issue.number);
    slots.workEnded++;
  }
}

export interface AttendDeps {
  store: JobStore;
  loop: Pick<IssueLoop, "retried">;
  stop: Stop;
  scheduler: Pick<Scheduler, "stop">;
  outage: Pick<Outage, "offlineAfter" | "forgeFailed">;
  gitCommand: Command;
  // Told each time an issue newly needs a person.
  hooks: { attention?: () => void };
  endStage(job: Job, outcome: string, reason?: string): void;
  worktreeOf(branch: string): Promise<string | undefined>;
  diskFailure(error: unknown): Promise<boolean>;
  retryDisk<T>(action: () => Promise<T>): Promise<T>;
}
// Retrying clears an earlier attention; a failure sets it and the run goes on.
export async function attend(
  deps: AttendDeps,
  issue: Issue,
  job: Job,
  action: () => Promise<void>,
): Promise<void> {
  const { store, loop, stop } = deps;
  try {
    // The budget resets when a run first takes the job up, not each time quota lets work() start again.
    const freshRun = !loop.retried.has(issue.number);
    loop.retried.add(issue.number);
    if (job.attention || (freshRun && job.failedStages)) {
      const changes: Partial<Job> = {
        attention: undefined,
        ...((freshRun || job.attention) && { failedStages: 0 }),
      };
      if (job.attention?.reason === "review-cap") changes.reviewRounds = 0;
      if (job.attention?.reason === "merge-fix-cap") changes.mergeFixRounds = 0;
      store.persist(job, changes);
    }
    await action();
  } catch (error) {
    // An interrupt ended a wait on the shared budget: the job is not at fault and stays as it was.
    if (error instanceof BudgetStopped && interrupted(stop)) {
      deps.endStage(job, "interrupted");
      return;
    }
    if (!(error instanceof AttentionError) && (await deps.diskFailure(error))) {
      deps.endStage(job, "disk");
      throw error;
    }
    if (error instanceof RankingError) {
      deps.endStage(job, "needs attention", String((error as Error).message));
      stop.stopping.abort();
      deps.scheduler.stop();
      throw error;
    }
    // A network failure that escaped a stage: pause the run, keep the status, and fill picks the job up once back online.
    if (
      !(error instanceof AttentionError) &&
      (await deps.outage.offlineAfter(error))
    ) {
      deps.endStage(job, "offline");
      return;
    }
    deps.endStage(job, "needs attention", String((error as Error).message));
    // An expired forge login blocks everything: it ends the run at once.
    if (
      !(error instanceof AttentionError) &&
      !(error instanceof StageFailure) &&
      !(error instanceof HostError)
    ) {
      if (classifyForgeError(error) === "auth")
        await deps.outage.forgeFailed(`#${issue.number}`, error);
    }
    // Only host faults end the run; anything else (stage, forge, tracker) pauses this issue.
    if (error instanceof HostError) throw error;
    const message = String((error as Error).message);
    const log = (error as StageFailure).log;
    await deps.retryDisk(async () =>
      store.persist(job, {
        attention: {
          reason:
            error instanceof AttentionError ? error.reason : "stage-failed",
          // Keep the end: failures (e.g. a verify logTail, up to 16 KB) end with the actual error.
          detail: message.slice(-20_000),
          ...(log && { log }),
          at: new Date().toISOString(),
        },
      }),
    );
    console.error(
      `[issue #${issue.number}] needs attention (${job.attention!.reason}): ${attentionSummary(job.attention!.detail, job.attention!.log)}`,
    );
    deps.hooks.attention?.();
    // The worktree and branches stay for a human; ignored files (node_modules, builds) do not.
    const worktree = await deps.worktreeOf(job.branch);
    if (worktree)
      await bestEffort(`clean ignored files of #${issue.number}`, () =>
        deps.gitCommand("git", ["clean", "-fdX"], { cwd: worktree }),
      );
  }
}
