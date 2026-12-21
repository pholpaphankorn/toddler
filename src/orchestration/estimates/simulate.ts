// Owns simulating tonight's queue many times to give finish times at the median and the 85th percentile. Leaves the fill rules to scheduler/fill-pass.ts and the per-issue estimates to timing/model.ts.
import { fillPass } from "../scheduler/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import { localWhen, type Scheduler } from "../scheduler/index.ts";
import { percentile, type Estimate } from "../../domain/timing/index.ts";

export const NIGHTS = 1000;
// The 85th percentile of a standard normal, to turn a band into a spread.
const Z85 = 1.0364333894937898;

export interface Queued {
  issue: Issue;
  // Numbers of issues that must finish before this one starts.
  blockedBy?: number[];
  estimate: Pick<Estimate, "median" | "band">;
}

export interface Finish {
  // Epoch milliseconds.
  ms: number;
  // Local time of day, with the month and day when it is a day or more away.
  local: string;
}

export interface QueueFinish {
  p50: Finish;
  p85: Finish;
}

// A small seeded generator, so a fixed seed gives the same nights.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(random: () => number): number {
  const u = 1 - random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

// Plays one night: starts what the fill pass admits, advances to the next finish, repeats. Returns minutes until the last finish.
function night(
  scheduler: Scheduler,
  queue: Queued[],
  minutes: Map<number, number>,
): number {
  let pending = queue.map((q) => q.issue);
  const blockers = new Map(
    queue.map((q) => [q.issue.number, q.blockedBy ?? []]),
  );
  const finished = new Set<number>();
  let running: { issue: Issue; end: number }[] = [];
  let at = 0;
  for (;;) {
    const fill = fillPass(
      scheduler,
      pending.filter((i) =>
        blockers
          .get(i.number)!
          .every((b) => finished.has(b) || !blockers.has(b)),
      ),
      {},
      running.map((r) => r.issue),
    );
    for (const { reservation } of fill.starts) reservation.release();
    for (const { issue } of fill.starts)
      running.push({ issue, end: at + minutes.get(issue.number)! });
    const started = new Set(fill.starts.map((s) => s.issue.number));
    pending = pending.filter((i) => !started.has(i.number));
    if (!running.length) return at;
    at = Math.min(...running.map((r) => r.end));
    for (const r of running) if (r.end <= at) finished.add(r.issue.number);
    running = running.filter((r) => r.end > at);
  }
}

// Finish times of the queue at the median and the 85th percentile over `nights` nights. Quota sleeps are not modelled.
export function simulateQueue(
  scheduler: Scheduler,
  queue: Queued[],
  { seed, nights = NIGHTS }: { seed: number; nights?: number },
): QueueFinish {
  const random = mulberry32(seed);
  const spreads = queue.map(({ estimate: { median, band } }) => ({
    mu: Math.log(median),
    sigma: Math.max(0, Math.log(band[1] / median) / Z85),
  }));
  const totals: number[] = [];
  for (let n = 0; n < nights; n++) {
    const minutes = new Map(
      queue.map((q, i) => [
        q.issue.number,
        Math.exp(spreads[i].mu + spreads[i].sigma * normal(random)),
      ]),
    );
    totals.push(night(scheduler, queue, minutes));
  }
  const now = scheduler.clock.now();
  const at = (q: number): Finish => {
    const ms = now + percentile(totals, q) * 60_000;
    return { ms, local: localWhen(ms, now) };
  };
  return { p50: at(0.5), p85: at(0.85) };
}
