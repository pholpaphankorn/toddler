// Owns the frame every finder session runs in: taking a slot, the session's stop at the deadline, its failure hook and giving the slot back, plus the stop line the roles share. Leaves what a role does inside its session to the role's file.
import { execFileSync } from "node:child_process";
import type { Issue } from "../issues/index.ts";
import {
  FINDER_MINUTES,
  StageCancelled,
  StageFailure,
} from "../stage/index.ts";
import type { FinderDeps, SessionSpec, Track } from "./contract.ts";
import type { GateDeps } from "./gate.ts";

// The stand-in for a running finder in the slot count: unlabelled, so it is never parallel-safe.
export const FINDER_ISSUE: Issue = {
  number: 0,
  title: "finder",
  body: "",
  labels: [],
};

// The slot a session holds while it runs: set while one runs, cleared when it ends.
export interface Slot {
  running?: Promise<void>;
}

// Starts a session in the slot when the slot is free, a stage fits before the deadline and a spare reservation exists. Returns whether it started.
export function openSession(
  deps: FinderDeps,
  slot: Slot,
  spec: SessionSpec,
  track: Track,
): boolean {
  if (slot.running || deps.pastDeadlineIn(FINDER_MINUTES)) return false;
  const reservation = deps.scheduler.pickSpare(spec.role, FINDER_ISSUE);
  if (!reservation) return false;
  spec.started?.();
  const { job } = spec;
  slot.running = (async () => {
    const ended = new AbortController();
    const deadlineHit = new AbortController();
    if (spec.deadlineAbort && deps.deadline !== undefined)
      deps.clock
        .wait(Math.max(0, deps.deadline - deps.clock.now()), ended.signal)
        .then(
          () => {
            if (!ended.signal.aborted) deadlineHit.abort();
          },
          () => {},
        );
    const signal = spec.deadlineAbort
      ? AbortSignal.any([deps.stopping, deadlineHit.signal])
      : deps.stopping;
    try {
      await spec.body({ signal, reservation });
    } catch (error) {
      deps.endStage(job, "failed");
      spec.failed(error, signal);
    } finally {
      spec.done?.();
      ended.abort();
      reservation.release();
      slot.running = undefined;
    }
  })();
  track(slot.running);
  return true;
}

// The stop line a session logs when its stage failed or was cancelled; an interrupt logs nothing, and any other error is the run's to raise.
export function stopped(prefix: string, error: unknown, signal: AbortSignal) {
  if (signal.aborted) return;
  if (!(error instanceof StageCancelled || error instanceof StageFailure))
    throw error;
  console.error(`[${prefix}] stopped: ${(error as Error).message}`);
}

// The host gate's collaborators for one role's findings, cut from the session deps.
export function gateFor(deps: FinderDeps, role: string): GateDeps {
  return {
    state: deps.state,
    tracker: deps.tracker,
    config: deps.config,
    forge: deps.forge,
    now: () => deps.clock.now(),
    runId: deps.findingRunId,
    wrote: (name) => deps.wrote(name),
    save: () => deps.save(),
    role,
  };
}

// A file as it is on a commit, for the gate's labelling rule; undefined when the commit has no such file.
export function readAt(root: string, sha: string) {
  return (path: string): string | undefined => {
    try {
      return execFileSync("git", ["show", `${sha}:${path}`], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return undefined;
    }
  };
}
