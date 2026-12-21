// Owns one fill pass: which issues start now and why others wait. Leaves ranking order and running the issues to other files.
import type { Role } from "../../domain/config/index.ts";
import { labels, ready, type Issue } from "../../domain/issues/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import type { Reservation, Scheduler } from "./index.ts";

export type WaitReason =
  | { kind: "no-slot" }
  | { kind: "not-parallel-safe"; blockers: Issue[] }
  | { kind: "quota" };

// `at` is the place in the pass's order, so a reader can interleave starts and waits.
export interface Start {
  at: number;
  issue: Issue;
  role: Role;
  stage: string;
  reservation: Reservation;
}
export interface Wait {
  at: number;
  issue: Issue;
  role: Role;
  stage: string;
  reason: WaitReason;
}
export interface Fill {
  starts: Start[];
  landing: Issue[];
  waits: Wait[];
  heldByQuota: boolean;
}

// One decision of what to start: merge fixes, then waiting jobs, then fresh issues.
// Reserves as it goes (the caller starts or releases every start) and never awaits.
export function fillPass(
  scheduler: Scheduler,
  issues: Issue[],
  jobs: Record<number, Job | undefined>,
  running: Issue[],
): Fill {
  const { config } = scheduler;
  const order = (issue: Issue) =>
    jobs[issue.number]?.mergeFix ? 0 : jobs[issue.number] ? 1 : 2;
  const fill: Fill = { starts: [], landing: [], waits: [], heldByQuota: false };
  const busy = [...running];
  try {
    [...issues]
      .sort((a, b) => order(a) - order(b))
      .forEach((issue, at) => {
        const job = jobs[issue.number];
        // On-hold or blocked labels hold approved work too.
        if (!ready(issue, config)) return;
        if (job?.status === "approved" || job?.status === "landing") {
          fill.landing.push(issue);
          return;
        }
        const role: Role =
          job?.status === "review" ? "review" : "implementation";
        const stage = job?.mergeFix
          ? `${role} (merge fix round ${job.mergeFixRounds})`
          : job?.reviewRounds
            ? `${role} (round ${job.reviewRounds})`
            : role;
        const wait = (reason: WaitReason) =>
          fill.waits.push({ at, issue, role, stage, reason });
        if (!scheduler.admit(issue, busy)) {
          const safe = (item: Issue) =>
            labels(item).includes(config.parallelLabel) ||
            scheduler.planParallel.has(item.number);
          if (busy.length >= config.maxParallelIssues)
            wait({ kind: "no-slot" });
          else
            wait({
              kind: "not-parallel-safe",
              blockers: busy.filter((item) => !safe(issue) || !safe(item)),
            });
          return;
        }
        const reservation = scheduler.pick(role, issue, job);
        if (!reservation) {
          fill.heldByQuota = true;
          wait({ kind: "quota" });
          return;
        }
        busy.push(issue);
        fill.starts.push({ at, issue, role, stage, reservation });
      });
  } catch (error) {
    // A failing ranker must not leak the picks already made.
    for (const { reservation } of fill.starts) reservation.release();
    throw error;
  }
  return fill;
}
