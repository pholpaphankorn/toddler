// Owns the frame every finder session runs in: one session at a time, the fit check against the run's deadline, the session's stop when the run stops, its failure hook and noting its end, plus the stop line the roles share. Leaves what a role does inside its session to the role's file.
import { execFileSync } from "node:child_process";
import type { Issue } from "../../domain/issues/index.ts";
import {
  FINDER_MINUTES,
  StageCancelled,
  StageFailure,
} from "../stage/index.ts";
import type { FinderParts, SessionSpec, Track } from "./contract.ts";

// The stand-in for a running finder in the slot count: unlabelled, so it is never parallel-safe.
export const FINDER_ISSUE: Issue = {
  number: 0,
  title: "finder",
  body: "",
  labels: [],
};

// Starts a session when no other runs, a stage fits before the deadline and a spare reservation exists. Returns whether it started.
export function openSession(
  { control, activity, agents }: FinderParts,
  spec: SessionSpec,
  track: Track,
): boolean {
  if (activity.finding || !control.fits(FINDER_MINUTES)) return false;
  const reservation = agents.scheduler.pickSpare(spec.role, FINDER_ISSUE);
  if (!reservation) return false;
  spec.started?.();
  const { job } = spec;
  const endFinding = activity.beginFinding(job.branch);
  const running = (async () => {
    try {
      await spec.body({ signal: control.stopping, reservation });
    } catch (error) {
      agents.endStage(job, "failed");
      spec.failed(error, control.stopping);
    } finally {
      reservation.release();
      endFinding();
    }
  })();
  track(running);
  return true;
}

// The stop line a session logs when its stage failed or was cancelled; an interrupt logs nothing, and any other error is the run's to raise.
export function stopped(prefix: string, error: unknown, signal: AbortSignal) {
  if (signal.aborted) return;
  if (!(error instanceof StageCancelled || error instanceof StageFailure))
    throw error;
  console.error(`[${prefix}] stopped: ${(error as Error).message}`);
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
