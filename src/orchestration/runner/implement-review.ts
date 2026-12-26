// Owns the implement-review loop: one fill of the free slots with issues, working an issue, landing it, and the attention handling around both. Leaves the run loop, the waits and recovery to index.ts, one issue's pipeline to issue.ts, candidate selection to candidates.ts and the finder loops to finders/.
import { classifyForgeError, type Forge } from "../../adapters/forge/index.ts";
import type { Base } from "../../adapters/tracker/index.ts";
import type { Provider } from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import {
  AttentionError,
  type Job,
  type State,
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
  type Reservation,
  type Scheduler,
} from "../scheduler/index.ts";
import { StageFailure } from "../stage/index.ts";
import { BudgetStopped } from "./budget.ts";
import { workOnce, type IssueDeps } from "./issue.ts";
import { FillReadFailed } from "./outage.ts";
import { bestEffort } from "./sweep.ts";

type Track = (promise: Promise<void>) => void;

// Live views of what the loop uses of the run, so a collaborator replaced on the Runner (a test double) is the one used.
export interface ImplementReviewDeps {
  state: State;
  forge: Forge;
  scheduler: Scheduler;
  clock: Clock;
  planning: Pick<PlanningGate, "enabled" | "checkFormat">;
  finders: Pick<Finders, "busy" | "startDue">;
  landing: Pick<Landing, "land">;
  timing?: Timing;
  issueDeps: IssueDeps;
  gitCommand: Command;
  deadline?: number;
  pastDeadline: boolean;
  // Aborted on interrupt; setting interrupted aborts it.
  stopping: AbortController;
  interrupted: boolean;
  // Issues working, landing, and a running finder.
  busy: number;
  working: Map<number, { issue: Issue; provider: Provider }>;
  landingJobs: Set<number>;
  retried: Set<number>;
  heldByQuota: boolean;
  heldIssues: number[];
  quotaSpans: Map<number, () => void>;
  workEnded: number;
  notifyAttention?: () => void;
  git(args: string[]): Promise<string>;
  readFrom(base: Base): Promise<void>;
  candidates(): Promise<Issue[]>;
  finished(number: number): boolean;
  persist(job: Job, changes: Partial<Job>): void;
  endStage(job: Job, outcome: string, reason?: string): void;
  worktreeOf(branch: string): Promise<string | undefined>;
  waitUntilReady(signal?: AbortSignal, poll?: boolean): Promise<boolean>;
  forgeRead<T>(key: string, call: () => Promise<T>): Promise<T>;
  forgeFailed(key: string, error: unknown): Promise<number>;
  offlineAfter(error: unknown): Promise<boolean>;
  diskFailure(error: unknown): Promise<boolean>;
  recoverDisk(error: unknown): Promise<boolean>;
  retryDisk<T>(action: () => Promise<T>): Promise<T>;
  // The Runner's own entries to the functions below, so a replaced one is the one called.
  land(issue: Issue): Promise<LandingEvent>;
  work(
    issue: Issue,
    baseBranch: string,
    baseRef?: string,
    first?: Reservation,
  ): Promise<void>;
  attend(issue: Issue, job: Job, action: () => Promise<void>): Promise<void>;
  syncQuotaSpans(): void;
}

// Start what can start: approved and resumed landing jobs go to landing, others take free slots.
export async function fill(
  deps: ImplementReviewDeps,
  baseBranch: string,
  track: Track,
): Promise<void> {
  if (!(await deps.waitUntilReady(deps.stopping.signal, true))) return;
  const base = await deps.forgeRead("fill base", () =>
    deps.forge.base(baseBranch),
  );
  const baseSha = await deps.git(["rev-parse", base.ref]);
  await deps.readFrom(base);
  if (!deps.planning.enabled)
    try {
      await deps.planning.checkFormat(undefined);
    } catch (error) {
      if (error instanceof FillReadFailed) throw error;
      console.error(`[format] ${(error as Error).message}`);
    }
  await deps.scheduler.refresh();
  deps.heldByQuota = false;
  const land = (issue: Issue) => track(deps.land(issue).then(() => {}));
  const pass = fillPass(
    deps.scheduler,
    await deps.candidates(),
    deps.state.jobs,
    [
      ...[...deps.working.values()].map((slot) => slot.issue),
      // A running finder holds a slot and, without the parallel-safe label, runs alone.
      ...(deps.finders.busy ? [FINDER_ISSUE] : []),
    ],
  );
  deps.heldByQuota = pass.heldByQuota;
  deps.heldIssues = pass.waits
    .filter((wait) => wait.reason.kind === "quota")
    .map((wait) => wait.issue.number);
  deps.syncQuotaSpans();
  // Between the finder's length and the stage timeout only a finder still fits: ready work waits for the next run.
  if (deps.pastDeadline) {
    for (const { reservation } of pass.starts) reservation.release();
    if (pass.starts.length || pass.waits.length || pass.landing.length) return;
  }
  for (const issue of pass.landing) land(issue);
  for (const { issue, reservation } of pass.starts) {
    deps.working.set(issue.number, { issue, provider: reservation.provider });
    track(
      deps
        .work(issue, base.branch, baseSha, reservation)
        .then(() => {
          // After an interrupt or fault, nothing new starts, landing included.
          if (
            !deps.interrupted &&
            deps.state.jobs[issue.number]?.status === "approved" &&
            !deps.finished(issue.number)
          )
            land(issue);
        })
        .finally(() => {
          deps.working.delete(issue.number);
          deps.workEnded++;
        }),
    );
  }
  if (
    !pass.starts.length &&
    !pass.waits.length &&
    !pass.landing.length &&
    !deps.working.size &&
    !deps.landingJobs.size
  )
    await deps.finders.startDue(base.branch, baseSha, track);
}

// Opens a quota wait for each newly held issue and closes it once the issue is no longer held.
export function syncQuotaSpans(deps: ImplementReviewDeps): void {
  if (!deps.timing) return;
  const held = new Set(deps.heldIssues);
  for (const [number, end] of deps.quotaSpans)
    if (!held.has(number)) {
      end();
      deps.quotaSpans.delete(number);
    }
  for (const number of held)
    if (!deps.quotaSpans.has(number))
      deps.quotaSpans.set(
        number,
        deps.timing.span("wait", number, {
          kind: "quota",
          reason:
            deps.scheduler.sleepPlan(deps.busy, true)?.detail ?? "quota hold",
        }),
      );
}

export async function work(
  deps: ImplementReviewDeps,
  issue: Issue,
  baseBranch: string,
  baseRef?: string,
  // The reservation fill made for the first stage; released when unused.
  first?: Reservation,
): Promise<void> {
  try {
    await workOnce(deps.issueDeps, issue, baseBranch, baseRef, first);
  } catch (error) {
    if (!(await deps.diskFailure(error))) throw error;
    first?.release();
    if (await deps.recoverDisk(error))
      await deps.work(issue, baseBranch, baseRef);
  }
}

// Landing only throws; the attention handling is ours. Undefined when the run was interrupted.
export async function land(
  deps: ImplementReviewDeps,
  issue: Issue,
): Promise<LandingEvent> {
  const job = deps.state.jobs[issue.number];
  deps.landingJobs.add(issue.number);
  let event: LandingEvent = "attention";
  // Past the --for deadline a landing stops waiting; its job keeps its status for the next run to resume.
  const ended = new AbortController();
  const deadlineHit = new AbortController();
  if (deps.deadline !== undefined) {
    deps.clock
      .wait(Math.max(0, deps.deadline - deps.clock.now()), ended.signal)
      .then(
        () => {
          if (!ended.signal.aborted) deadlineHit.abort();
        },
        () => {},
      );
  }
  const signal = AbortSignal.any([deps.stopping.signal, deadlineHit.signal]);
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
    deps.landingJobs.delete(issue.number);
    deps.workEnded++;
  }
}

// Retrying clears an earlier attention; a failure sets it and the run goes on.
export async function attend(
  deps: ImplementReviewDeps,
  issue: Issue,
  job: Job,
  action: () => Promise<void>,
): Promise<void> {
  try {
    // The budget resets when a run first takes the job up, not each time quota lets work() start again.
    const freshRun = !deps.retried.has(issue.number);
    deps.retried.add(issue.number);
    if (job.attention || (freshRun && job.failedStages)) {
      const changes: Partial<Job> = {
        attention: undefined,
        ...((freshRun || job.attention) && { failedStages: 0 }),
      };
      if (job.attention?.reason === "review-cap") changes.reviewRounds = 0;
      if (job.attention?.reason === "merge-fix-cap") changes.mergeFixRounds = 0;
      deps.persist(job, changes);
    }
    await action();
  } catch (error) {
    // An interrupt ended a wait on the shared budget: the job is not at fault and stays as it was.
    if (error instanceof BudgetStopped && deps.interrupted) {
      deps.endStage(job, "interrupted");
      return;
    }
    if (!(error instanceof AttentionError) && (await deps.diskFailure(error))) {
      deps.endStage(job, "disk");
      throw error;
    }
    if (error instanceof RankingError) {
      deps.endStage(job, "needs attention", String((error as Error).message));
      deps.interrupted = true;
      deps.scheduler.stop();
      throw error;
    }
    // A network failure that escaped a stage: pause the run, keep the status, and fill picks the job up once back online.
    if (
      !(error instanceof AttentionError) &&
      (await deps.offlineAfter(error))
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
        await deps.forgeFailed(`#${issue.number}`, error);
    }
    // Only host faults end the run; anything else (stage, forge, tracker) pauses this issue.
    if (error instanceof HostError) throw error;
    const message = String((error as Error).message);
    const log = (error as StageFailure).log;
    await deps.retryDisk(async () =>
      deps.persist(job, {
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
    deps.notifyAttention?.();
    // The worktree and branches stay for a human; ignored files (node_modules, builds) do not.
    const worktree = await deps.worktreeOf(job.branch);
    if (worktree)
      await bestEffort(`clean ignored files of #${issue.number}`, () =>
        deps.gitCommand("git", ["clean", "-fdX"], { cwd: worktree }),
      );
  }
}
