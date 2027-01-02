// Owns deciding what a run does after a pass: go again, wait for running work, or, with nothing running, stop, wait for a forge retry or sleep until quota returns; and the facts that rests on. Leaves acting on the answer to wait-or-stop.ts and the wake time to the scheduler.
import type { StopReason } from "../../../domain/outcome/index.ts";
import type { Pass } from "./get-ready.ts";
import type { LoopRun } from "./record.ts";
import type { Started } from "./start-work.ts";

// What the run knows right now. A failure background work ended with is raised here, unless the pass begins again anyway.
export function takeStock(
  loop: LoopRun,
  pass: Pass,
  started: Started,
): PassFacts {
  const { control, activity, outage, issues, failure } = loop;
  const { stageTimeoutMinutes } = loop.project.config;
  const { scheduler } = loop.agents;
  if (failure && !started.startOver) throw failure.error;
  const { busy } = activity;
  return {
    startOver: started.startOver,
    busy: busy > 0,
    stale: activity.ended !== started.endedBefore,
    interrupted: control.stopped,
    pastDeadline: !control.fits(stageTimeoutMinutes),
    lastStart: control.lastStart(stageTimeoutMinutes),
    heldByQuota: issues.heldByQuota,
    server: control.server,
    // A skipped issue or poll is waiting out its backoff: the run is not done.
    retryAt: outage.retryAt(pass.from),
    quotaSleep: scheduler.sleepPlan(busy, issues.heldByQuota),
    anyAvailable: scheduler.anyAvailable(),
  };
}

export interface PassFacts extends IdleFacts {
  // A read found the run offline or rate limited, and that is over now.
  startOver: boolean;
  // Something is working, landing or finding.
  busy: boolean;
  // Work ended while the pass was reading, so what it read may be old.
  stale: boolean;
}

export type Next = { do: "again" } | { do: "work" } | IdleDecision;

// What the run does after a pass. Only an idle run may stop for lack of work (spec 23), and one whose view is stale reads
// the backlog again first: work that ended can have unblocked an issue, written one or freed a slot the pass saw taken.
export function decideNext(facts: PassFacts): Next {
  if (facts.startOver) return { do: "again" };
  if (facts.busy) return { do: "work" };
  if (facts.stale) return { do: "again" };
  return idleDecision(facts);
}

// What the run knows when nothing is working, landing or finding.
export interface IdleFacts {
  interrupted: boolean;
  // A stage would no longer fit before the deadline.
  pastDeadline: boolean;
  // The last moment a stage could still start; Infinity without a deadline.
  lastStart: number;
  // The last fill held work back for quota.
  heldByQuota: boolean;
  // Server mode: quota running out ends the run instead of sleeping.
  server: boolean;
  // When the soonest backed-off forge call may run again, if one is owed a retry.
  retryAt?: number;
  // When quota is due back and the line that says so; none when nothing is held or no reset is known.
  quotaSleep?: { at: number; detail: string };
  // Some provider has quota left.
  anyAvailable: boolean;
}

export type IdleDecision =
  // `say` is a line to log before stopping.
  | { do: "stop"; stop: StopReason; say?: string }
  // A quiet wait for a forge retry: not logged and not counted as slept.
  | { do: "wait"; until: number }
  // The quota sleep: logged, timed and counted.
  | { do: "sleep"; until: number; detail: string };

const stop = (
  kind: Exclude<StopReason, { error: Error }>["kind"],
): IdleDecision & { do: "stop" } => ({ do: "stop", stop: { kind } });

export function idleDecision(facts: IdleFacts): IdleDecision {
  if (facts.interrupted) return stop("interrupted");
  // No stage can start, or none before the run would wake: work held for quota makes it a quota sleep.
  const outOfTime = stop(facts.heldByQuota ? "waiting-on-quota" : "deadline");
  if (facts.pastDeadline) return outOfTime;
  const quota = facts.quotaSleep;
  if (facts.retryAt !== undefined) {
    // A server run ends rather than spend hosted minutes asleep, backoff or not.
    if (facts.server && quota) return stop("waiting-on-quota");
    // Wake at the earlier of the forge retry and a quota hold's end, never past the last moment a stage could start.
    const until = Math.min(facts.retryAt, quota?.at ?? facts.retryAt);
    return until > facts.lastStart ? outOfTime : { do: "wait", until };
  }
  if (!quota)
    return stop(
      facts.anyAvailable
        ? "no-available-issues"
        : facts.server
          ? "waiting-on-quota"
          : "no-provider-quota",
    );
  // A server run ends rather than spend hosted minutes asleep.
  if (facts.server)
    return {
      ...stop("waiting-on-quota"),
      say: `[run] ${quota.detail.replace(/^sleeping/, "not sleeping (server mode); would wake")}`,
    };
  if (quota.at > facts.lastStart) return outOfTime;
  return { do: "sleep", until: quota.at, detail: quota.detail };
}
