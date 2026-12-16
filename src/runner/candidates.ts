// Owns candidate selection: which open issues may start now, the request check it asks, and whether an issue is finished. Leaves the fill pass and the run loop to index.ts.
import type { Issue } from "../issues/index.ts";
import type { Config } from "../config/index.ts";
import type { Forge } from "../forge/index.ts";
import type { State } from "../jobs.ts";
import type { Tracker } from "../tracker/index.ts";

// Live views of what candidate selection uses, so a collaborator replaced on the Runner (a test double) is the one used.
export interface CandidateDeps {
  config: Pick<Config, "landing">;
  forge: Forge;
  tracker: Tracker;
  state: State;
  working: Map<number, unknown>;
  landingJobs: Set<number>;
  started: string;
  requested: Map<number, boolean | undefined>;
  sweepPending: boolean;
  forgeRead<T>(key: string, call: () => Promise<T>): Promise<T>;
  guarded<T>(key: string, call: () => Promise<T>): Promise<T | undefined>;
  backingOff(key: string): boolean;
  sweep(issues?: Issue[]): Promise<void>;
  noteAdults(issues: Issue[]): Promise<void>;
  branch(number: number): string;
}

// Landed, or approved and waiting on phol: a PR on hold, or a local run on hold.
export function finished(deps: CandidateDeps, number: number): boolean {
  const job = deps.state.jobs[number];
  return (
    job?.status === "landed" ||
    // With auto-merge on, an approved job with a PR is back from a merge fix and lands again.
    (job?.status === "approved" &&
      deps.config.landing === "hold" &&
      (!!job.pr || !deps.forge.request))
  );
}
export async function candidates(deps: CandidateDeps): Promise<Issue[]> {
  const issues = await deps.forgeRead("fill issues", () =>
    deps.tracker.issues(),
  );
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
