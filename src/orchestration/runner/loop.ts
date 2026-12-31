// Owns the run loop: starting up, one pass over and over (get ready, start work, decide, wait or stop), the levels that catch a failure and ending the run. Leaves the decision to idle.ts, choosing and starting issues to implement-review.ts, and building and connecting the steps to index.ts.
import type { Config } from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import type { RunOutcome, StopReason } from "../../domain/outcome/index.ts";
import { RankingError } from "../../domain/rankers/index.ts";
import type { Timing } from "../../domain/timing/index.ts";
import { forgeFacts, type Forge } from "../../adapters/forge/index.ts";
import type { Base } from "../../adapters/tracker/index.ts";
import { fillReserveMinutes, type Finders } from "../finders/index.ts";
import type { Landing } from "../landing/index.ts";
import type { PlanningGate } from "../planning/index.ts";
import type { Clock, Scheduler } from "../scheduler/index.ts";
import type { RunBase } from "./base.ts";
import { decideNext, type Next, type PassFacts } from "./idle.ts";
import type { IssueLoop, Picks } from "./implement-review.ts";
import { FillReadFailed, ForgeAuthError, type Outage } from "./outage.ts";
import { busyCount, type Slots } from "./slots.ts";
import { interrupted, lastStart, pastDeadline, type Stop } from "./stop.ts";

export type Track = (promise: Promise<void>) => void;

// What one run keeps between its passes.
export interface Progress {
  // Work going on in the background; none of these rejects.
  inflight: Set<Promise<void>>;
  // The first failure background work ended with; the next pass raises it.
  failure?: { error: unknown };
  sleptMs: number;
}
// What getting ready found out for the rest of its pass.
export interface Pass {
  // When the pass began: a backoff that ends after it is still owed a retry.
  from: number;
  // A read the fill needs is waiting out its backoff, so nothing can be chosen.
  readsWait: boolean;
}
// How the pass's attempt to start work went.
export interface Started {
  // A read found the run offline or rate limited; the wait is over, so the pass begins again.
  startOver: boolean;
  // The count of ended work when the attempt began.
  endedBefore: number;
}

// The steps of a run, each already connected to the parts it uses.
export interface Steps {
  startUp(baseBranch: string, swept: boolean): Promise<void>;
  getReady(baseBranch: string, progress: Progress): Promise<Pass>;
  startWork(
    baseBranch: string,
    pass: Pass,
    progress: Progress,
  ): Promise<Started>;
  takeStock(started: Started, pass: Pass, progress: Progress): PassFacts;
  waitOrStop(
    next: Next,
    pass: Pass,
    progress: Progress,
  ): Promise<StopReason | undefined>;
  recoverPass(
    progress: Progress,
    pass: () => Promise<StopReason | undefined>,
  ): Promise<StopReason | undefined>;
  endOnFault(
    progress: Progress,
    body: () => Promise<StopReason>,
  ): Promise<StopReason>;
  finish(stop: StopReason, sleptMs: number): Promise<void>;
  outcome(stop: StopReason, sleptMs: number): RunOutcome;
}

// `swept` says the session already swept, so starting up does not do it again.
export async function run(
  steps: Steps,
  baseBranch: string,
  swept = false,
): Promise<RunOutcome> {
  const progress: Progress = { inflight: new Set(), sleptMs: 0 };
  const stop = await steps.endOnFault(progress, async () => {
    await steps.startUp(baseBranch, swept);
    let stop: StopReason | undefined;
    while (!stop)
      stop = await steps.recoverPass(progress, () =>
        onePass(steps, baseBranch, progress),
      );
    return stop;
  });
  await steps.finish(stop, progress.sleptMs);
  return steps.outcome(stop, progress.sleptMs);
}

// One pass: undefined to go again, or why the run stops.
export async function onePass(
  steps: Steps,
  baseBranch: string,
  progress: Progress,
): Promise<StopReason | undefined> {
  const pass = await steps.getReady(baseBranch, progress);
  const started = await steps.startWork(baseBranch, pass, progress);
  // Taken in one step with no wait before the decision, so no work can end or fail unseen in between.
  const next = decideNext(steps.takeStock(started, pass, progress));
  return steps.waitOrStop(next, pass, progress);
}

export interface StartUpDeps {
  forge: Config["forge"];
  base: RunBase;
  loop: IssueLoop;
  outage: Pick<Outage, "retrying">;
  timing?: Timing;
  planning: Pick<PlanningGate, "planFirst">;
  removeLeftovers(): Promise<void>;
  sweep(): Promise<void>;
  resume(baseBranch: string): Promise<void>;
}
export async function startUp(
  deps: StartUpDeps,
  baseBranch: string,
  swept: boolean,
): Promise<void> {
  deps.base.branch = baseBranch;
  deps.timing?.record("run-start", undefined, { base: baseBranch });
  deps.loop.started = new Date().toISOString();
  deps.loop.retried.clear();
  deps.outage.retrying = !forgeFacts[deps.forge].local;
  await deps.removeLeftovers();
  if (!swept) await deps.sweep();
  await deps.resume(baseBranch);
  await deps.planning.planFirst();
}

export interface GetReadyDeps {
  clock: Clock;
  stop: Stop;
  slots: Slots;
  outage: Pick<Outage, "waitOnline" | "fillBackingOff">;
  landing: Pick<Landing, "recheck">;
  finders: Pick<Finders, "busy">;
  planning: Pick<PlanningGate, "enabled" | "planFirst">;
  forge: Pick<Forge, "base">;
  readFrom(base: Base): Promise<void>;
  cleanLanded(): Promise<void>;
}
export async function getReady(
  deps: GetReadyDeps,
  baseBranch: string,
  progress: Progress,
): Promise<Pass> {
  const { planning, slots } = deps;
  await deps.outage.waitOnline();
  const from = deps.clock.now();
  // Manual-merge rechecks: a backed-off one waits for its retry beside the rest of the work.
  await deps.landing.recheck(deps.stop.stopping.signal);
  await deps.cleanLanded();
  const pass = { from, readsWait: deps.outage.fillBackingOff(from) };
  // A new plan only between batches: never while an issue is running (one only landing is not running), so work in flight is not reordered.
  if (
    mayStart(deps.stop, pass, progress) &&
    planning.enabled &&
    !slots.working.size &&
    !deps.finders.busy
  ) {
    // Read the current base first (a files tracker reads a fixed commit), so landed findings are seen before they are chosen from. A failed read leaves the old view; starting work reports it.
    try {
      await deps.readFrom(await deps.forge.base(baseBranch));
    } catch {}
    await planning.planFirst();
  }
  return pass;
}

const mayStart = (stop: Stop, pass: Pass, progress: Progress): boolean =>
  !interrupted(stop) && !pass.readsWait && !progress.failure;

export interface StartWorkDeps {
  stop: Stop;
  clock: Clock;
  slots: Slots;
  loops: readonly string[];
  stageTimeoutMinutes: number;
  outage: Pick<Outage, "readFailed">;
  fill(baseBranch: string, track: Track): Promise<void>;
}
export async function startWork(
  deps: StartWorkDeps,
  baseBranch: string,
  pass: Pass,
  progress: Progress,
): Promise<Started> {
  const { slots, loops } = deps;
  const endedBefore = slots.workEnded;
  // Slots are filled only while the shortest session this run could start still fits before the deadline.
  const fits =
    loops.length > 0 &&
    !pastDeadline(
      deps.stop,
      deps.clock.now(),
      fillReserveMinutes(loops, deps.stageTimeoutMinutes),
    );
  if (mayStart(deps.stop, pass, progress) && fits)
    try {
      await deps.fill(baseBranch, tracked(progress));
    } catch (error) {
      if (!(error instanceof FillReadFailed)) throw error;
      if ((await deps.outage.readFailed(error)) === "start-over")
        return { startOver: true, endedBefore };
    }
  return { startOver: false, endedBefore };
}
// Keeps background work in the run's sight: its failure is noted, never thrown, and it is forgotten once it ends.
const tracked =
  (progress: Progress): Track =>
  (promise) => {
    const kept = promise
      .catch((error) => {
        progress.failure ??= { error };
      })
      .finally(() => progress.inflight.delete(kept));
    progress.inflight.add(kept);
  };

export interface TakeStockDeps {
  stop: Stop;
  clock: Clock;
  slots: Slots;
  loop: Pick<IssueLoop, "heldByQuota">;
  finders: Pick<Finders, "busy">;
  outage: Pick<Outage, "retryAt">;
  scheduler: Pick<Scheduler, "sleepPlan" | "anyAvailable">;
  stageTimeoutMinutes: number;
  server: boolean;
}
// What the run knows right now. A failure background work ended with is raised here, unless the pass begins again anyway.
export function takeStock(
  deps: TakeStockDeps,
  started: Started,
  pass: Pass,
  progress: Progress,
): PassFacts {
  const { stop, slots, loop, scheduler } = deps;
  if (progress.failure && !started.startOver) throw progress.failure.error;
  const busy = busyCount(slots, deps.finders.busy);
  return {
    startOver: started.startOver,
    busy: busy > 0,
    stale: slots.workEnded !== started.endedBefore,
    interrupted: interrupted(stop),
    pastDeadline: pastDeadline(
      stop,
      deps.clock.now(),
      deps.stageTimeoutMinutes,
    ),
    lastStart: lastStart(stop, deps.stageTimeoutMinutes),
    heldByQuota: loop.heldByQuota,
    server: deps.server,
    // A skipped issue or poll is waiting out its backoff: the run is not done.
    retryAt: deps.outage.retryAt(pass.from),
    quotaSleep: scheduler.sleepPlan(busy, loop.heldByQuota),
    anyAvailable: scheduler.anyAvailable(),
  };
}

export interface FillDeps {
  loops: readonly string[];
  slots: Slots;
  outage: Pick<Outage, "forgeRead">;
  forge: Pick<Forge, "base">;
  scheduler: Pick<Scheduler, "refresh">;
  finders: Pick<Finders, "busy" | "startDue">;
  git(args: string[]): Promise<string>;
  waitUntilReady(): Promise<boolean>;
  readQueue(base: Base): Promise<Issue[]>;
  choose(issues: Issue[]): Picks;
  start(picks: Picks, base: Base, baseSha: string, track: Track): boolean;
}
// Fills the free slots, on a base read once: the issues first, then a finder only when they are idle and no work ended meanwhile.
export async function fill(
  deps: FillDeps,
  baseBranch: string,
  track: Track,
): Promise<void> {
  const { slots, finders } = deps;
  const issues = deps.loops.includes("implement-review");
  if (!issues && finders.busy) return;
  const endedBefore = slots.workEnded;
  if (!(await deps.waitUntilReady())) return;
  const base = await deps.outage.forgeRead("fill base", () =>
    deps.forge.base(baseBranch),
  );
  const baseSha = await deps.git(["rev-parse", base.ref]);
  if (issues) {
    const queue = await deps.readQueue(base);
    // Choosing reserves quota and starting takes it over, with no wait in between, so no reservation is left behind.
    if (!deps.start(deps.choose(queue), base, baseSha, track)) return;
  } else await deps.scheduler.refresh();
  // Work that ended during the reads can have written an issue this pass did not see: no finder starts on that stale view, and the run loop reads again (spec 23).
  if (slots.workEnded !== endedBefore) return;
  await finders.startDue(base.branch, baseSha, track);
}

export interface WaitDeps {
  clock: Clock;
  stop: Stop;
  slots: Slots;
  outage: Pick<Outage, "retryAt">;
  scheduler: Pick<Scheduler, "nextPollAt" | "poll">;
  finders: Pick<Finders, "busy">;
  timing?: Timing;
  // Counts the time the run sat idle waiting for a role session.
  waitedForRole(ms: number): void;
}
// Carries out what was decided; answers why the run stops, when it does.
export async function waitOrStop(
  deps: WaitDeps,
  next: Next,
  pass: Pass,
  progress: Progress,
): Promise<StopReason | undefined> {
  const { clock, stop } = deps;
  switch (next.do) {
    case "again":
      return undefined;
    case "work":
      await waitForWork(deps, pass, progress);
      return undefined;
    case "wait":
      await clock.wait(
        Math.max(0, next.until - clock.now()),
        stop.stopping.signal,
      );
      return undefined;
    case "sleep":
      await sleep(deps, next.until, next.detail, progress);
      return interrupted(stop)
        ? { kind: "interrupted-while-sleeping" }
        : undefined;
    case "stop":
      if (next.say) console.log(next.say);
      return next.stop;
  }
}
// The one wait while something is busy: a slot or landing finishing, a backed-off call's retry, or the quota poll falling due.
async function waitForWork(
  deps: WaitDeps,
  pass: Pass,
  progress: Progress,
): Promise<void> {
  const { clock, stop, slots, scheduler } = deps;
  // Idle except for a role session: the run waits for role work, then checks the backlog again.
  const roleWaitFrom =
    deps.finders.busy && !slots.working.size && !slots.landing.size
      ? clock.now()
      : undefined;
  const cancel = new AbortController();
  const timer = (at: number, name: string) =>
    clock
      .wait(
        Math.max(0, at - clock.now()),
        AbortSignal.any([stop.stopping.signal, cancel.signal]),
      )
      .then(() => name);
  const waits: Promise<unknown>[] = [...progress.inflight];
  // Re-armed every pass for the time left, so a wait that ends early still polls.
  // After an interrupt only in-flight work is awaited; an aborted wait would return at once and spin.
  const due = scheduler.nextPollAt();
  if (due !== undefined && !interrupted(stop)) waits.push(timer(due, "poll"));
  // A backed-off issue or poll is retried on time, whatever else is running.
  const retry = deps.outage.retryAt(pass.from);
  if (retry !== undefined && !interrupted(stop))
    waits.push(timer(retry, "retry"));
  const woke = await Promise.race(waits);
  cancel.abort();
  if (roleWaitFrom !== undefined)
    deps.waitedForRole(clock.now() - roleWaitFrom);
  if (woke === "poll" && !interrupted(stop) && clock.now() >= due!)
    await scheduler.poll();
}
// Sleeps until quota is due back or an interrupt, and counts the time slept.
async function sleep(
  deps: Pick<WaitDeps, "clock" | "stop" | "timing">,
  until: number,
  detail: string,
  progress: Progress,
): Promise<void> {
  const { clock, stop } = deps;
  console.log(`[run] ${progress.sleptMs > 0 ? "still " : ""}${detail}`);
  const from = clock.now();
  const asleep = deps.timing?.span("sleeping", undefined, { reason: detail });
  await clock.wait(Math.max(0, until - from), stop.stopping.signal);
  asleep?.({ result: interrupted(stop) ? "interrupted" : "woke" });
  progress.sleptMs += clock.now() - from;
  console.log("[run] woke");
}

// A promise settling here can still add another; wait until none is left.
async function settled(progress: Progress): Promise<void> {
  while (progress.inflight.size) await Promise.all(progress.inflight);
}
export interface RecoverPassDeps {
  diskFailure(error: unknown): Promise<boolean>;
  recoverDisk(error: unknown): Promise<boolean>;
}
// A pass that failed for want of disk space waits for it and goes again; any other failure is passed on.
export async function recoverPass(
  deps: RecoverPassDeps,
  progress: Progress,
  pass: () => Promise<StopReason | undefined>,
): Promise<StopReason | undefined> {
  try {
    return await pass();
  } catch (error) {
    if (!(await deps.diskFailure(error))) throw error;
    progress.failure = undefined;
    if (await deps.recoverDisk(error)) return undefined;
    await settled(progress);
    return { kind: "interrupted" };
  }
}
export interface EndOnFaultDeps {
  stop: Stop;
  scheduler: Pick<Scheduler, "stop">;
}
// Only host faults (and ranking failures) end the run: nothing new starts, and in-flight stages end first.
export async function endOnFault(
  deps: EndOnFaultDeps,
  progress: Progress,
  body: () => Promise<StopReason>,
): Promise<StopReason> {
  try {
    return await body();
  } catch (error) {
    deps.stop.stopping.abort();
    if (error instanceof RankingError || error instanceof ForgeAuthError)
      deps.scheduler.stop();
    await settled(progress);
    return { kind: "host-error", error: error as Error };
  }
}

export interface FinishDeps {
  outage: Pick<Outage, "end">;
  loop: Pick<IssueLoop, "quotaSpans">;
  timing?: Timing;
  readBaseAgain(): Promise<void>;
}
export async function finish(
  deps: FinishDeps,
  stop: StopReason,
  sleptMs: number,
): Promise<void> {
  await deps.readBaseAgain();
  deps.outage.end();
  for (const end of deps.loop.quotaSpans.values()) end();
  deps.loop.quotaSpans.clear();
  deps.timing?.record("run-end", undefined, { stop: stop.kind, sleptMs });
}
