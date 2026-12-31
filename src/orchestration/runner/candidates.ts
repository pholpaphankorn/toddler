// Owns candidate selection: which open issues may start now, the request check it asks, and whether an issue is finished. Leaves starting them to implement-review.ts and the run loop to loop.ts.
import type { Issue } from "../../domain/issues/index.ts";
import type { Config } from "../../domain/config/index.ts";
import type { Forge } from "../../adapters/forge/index.ts";
import type { Job, State } from "../../domain/jobs/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";

export interface CandidateDeps {
  config: Pick<Config, "landing">;
  forge: Forge;
  tracker: Tracker;
  state: State;
  persist(job: Job, changes: Partial<Job>): void;
  working: Map<number, unknown>;
  landingJobs: Set<number>;
  landedThisRun: Set<number>;
  // When the run started, and whether a sweep is still owed: both change during a run, so they are read live.
  readonly started: string;
  readonly sweepPending: boolean;
  requested: Map<number, boolean | undefined>;
  forgeRead<T>(key: string, call: () => Promise<T>): Promise<T>;
  guarded<T>(key: string, call: () => Promise<T>): Promise<T | undefined>;
  backingOff(key: string): boolean;
  sweep(issues?: Issue[]): Promise<void>;
  noteAdults(issues: Issue[]): Promise<void>;
  branch(number: number): string;
}

// Landed, or approved and waiting on phol: a PR on hold, or a local run on hold.
export function finished(
  deps: Pick<CandidateDeps, "config" | "forge" | "state">,
  number: number,
): boolean {
  const job = deps.state.jobs[number];
  return (
    job?.status === "landed" ||
    // With auto-merge on, an approved job with a PR is back from a merge fix and lands again.
    (job?.status === "approved" &&
      (deps.config.landing === "hold" ||
        (!!job.holdReason && job.holdReviewedSha === job.reviewedSha)) &&
      (!!job.pr || !deps.forge.request))
  );
}
// Landing by push, finished off whatever the open backlog says: a closure that failed is retried, and a push that reached
// the base but whose issue left the backlog (closed by the pushed commit) is recorded as landed.
async function reconcile(deps: CandidateDeps, issues: Issue[]) {
  if (deps.config.landing !== "push") return;
  for (const job of Object.values(deps.state.jobs)) {
    if (deps.working.has(job.number) || deps.landingJobs.has(job.number))
      continue;
    const close = () => deps.forge.closeIssue?.(job.number);
    if (job.status === "landed" && job.closePending) {
      await deps.guarded(`close #${job.number}`, async () => {
        await close()?.();
        deps.persist(job, { closePending: undefined });
      });
    } else if (
      (job.status === "approved" || job.status === "landing") &&
      !job.pr &&
      job.reviewedSha &&
      !issues.some((issue) => issue.number === job.number)
    ) {
      await deps.guarded(`reconcile #${job.number}`, async () => {
        const polled = await deps.forge.poll({
          branch: job.branch,
          sha: job.rebuiltSha ?? job.deliveredSha ?? job.reviewedSha!,
          base: job.baseBranch,
        });
        if (polled.state !== "landed") return;
        deps.persist(job, { status: "landed", landedByPush: true });
        deps.landedThisRun.add(job.number);
      });
    }
  }
}
// `preview` (toddler plan) holds no run lock, so it reads only and never closes issues or writes state.
export async function candidates(
  deps: CandidateDeps,
  preview = false,
): Promise<Issue[]> {
  const issues = await deps.forgeRead("fill issues", () =>
    deps.tracker.issues(),
  );
  if (!preview) await reconcile(deps, issues);
  if (deps.sweepPending) await deps.sweep(issues);
  await deps.noteAdults(issues);
  const result: Issue[] = [];
  for (const issue of issues) {
    const attention = deps.state.jobs[issue.number]?.attention;
    if (
      deps.working.has(issue.number) ||
      deps.landingJobs.has(issue.number) ||
      // Needs attention since this run started: skipped until the next run.
      (attention && attention.at >= deps.started) ||
      // A base that refused the push would refuse it again: left until the job is reset by hand.
      attention?.reason === "push-refused" ||
      finished(deps, issue.number) ||
      // Its comments read is backing off: it takes no slot until the retry is due.
      deps.backingOff(`comments #${issue.number}`)
    )
      continue;
    // No job yet: skip an issue that already has a request, a closed one included.
    if (!deps.state.jobs[issue.number]) {
      if (!deps.requested.has(issue.number)) {
        // Only an answer is remembered; a failed ask backs off and is asked again.
        const asked = await deps.guarded(`hasRequest #${issue.number}`, () =>
          deps.forge.hasRequest(deps.branch(issue.number)),
        );
        if (asked !== undefined) deps.requested.set(issue.number, asked);
      }
      if (deps.requested.get(issue.number) !== false) continue;
    }
    const blocked = await deps.guarded(`blocked #${issue.number}`, () =>
      deps.tracker.blocked(
        issue,
        (number) => deps.state.jobs[number]?.status === "landed",
      ),
    );
    if (blocked === false) result.push(issue);
  }
  return result;
}
