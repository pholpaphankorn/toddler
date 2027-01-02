// Owns the run's terms and its stop control: the loops it holds, the deadline, the graceful stop and the forced one, and what they say about starting a stage. Leaves who asks for a stop to the session, ending the run to loop/, and what is going on right now to activity.ts.
import type { Project } from "../project/index.ts";

export { createActivity, type Activity } from "./activity.ts";

export interface Control {
  // The loops this run holds.
  readonly loops: readonly string[];
  // Server mode: quota running out ends the run instead of sleeping.
  readonly server: boolean;
  // Aborted by stop(), so waits end at once and nothing new starts.
  readonly stopping: AbortSignal;
  // Aborted only by forceStop(), so a graceful stop lets deliveries finish.
  readonly forced: AbortSignal;
  // Whether stop() was called.
  readonly stopped: boolean;
  // Clock time (ms) by which every stage must have ended; with none, the run goes on until the work is done.
  readonly deadline?: number;
  stop(): void;
  // Ends what a graceful stop lets finish. It does not itself stop the run: call stop() too.
  forceStop(): void;
  // Whether a stage of this many minutes, started now, ends before the deadline.
  fits(minutes: number): boolean;
  // The last moment a stage of this many minutes could still start; Infinity without a deadline.
  lastStart(minutes: number): number;
}

// On what terms the run runs.
export interface Terms {
  // Default: every loop the config enables.
  loops?: readonly string[];
  // Set by `--for`; none: no deadline.
  deadline?: number;
  // Default: a host run, which sleeps.
  server?: boolean;
}

export function createControl({
  project: { config, clock },
  terms: { loops = config.loops, deadline, server = false } = {},
}: {
  project: Pick<Project, "config" | "clock">;
  terms?: Terms;
}): Control {
  const stopping = new AbortController();
  const forced = new AbortController();
  const lastStart = (minutes: number) =>
    (deadline ?? Infinity) - minutes * 60_000;
  return {
    loops,
    server,
    stopping: stopping.signal,
    forced: forced.signal,
    get stopped() {
      return stopping.signal.aborted;
    },
    deadline,
    stop: () => stopping.abort(),
    forceStop: () => forced.abort(),
    fits: (minutes) => clock.now() <= lastStart(minutes),
    lastStart,
  };
}
