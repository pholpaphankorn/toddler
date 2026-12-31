// Owns the run's stop control: the graceful stop, the forced one and the deadline, and what they say about starting a stage. Leaves who asks for a stop to the session, and ending the run to loop.ts.

export interface Stop {
  // Aborted on interrupt, so waits end at once and nothing new starts.
  stopping: AbortController;
  // Aborted only by a forced stop, so a graceful one lets deliveries finish.
  forced: AbortController;
  // Clock time (ms) by which every stage must have ended; none runs until the work is done.
  deadline?: number;
}

export const createStop = (deadline?: number): Stop => ({
  stopping: new AbortController(),
  forced: new AbortController(),
  deadline,
});

export const interrupted = (stop: Stop): boolean =>
  stop.stopping.signal.aborted;

// True once a stage of this many minutes would not fit before the deadline.
export const pastDeadline = (
  stop: Stop,
  now: number,
  minutes: number,
): boolean =>
  stop.deadline !== undefined && now + minutes * 60_000 > stop.deadline;

// The last moment a stage of this many minutes could still start; Infinity without a deadline.
export const lastStart = (stop: Stop, minutes: number): number =>
  (stop.deadline ?? Infinity) - minutes * 60_000;
