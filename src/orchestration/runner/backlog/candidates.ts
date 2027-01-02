// Owns candidate selection: which open issues may start now, the request check it asks, whether an issue is finished, and finishing off work already landed by push. Leaves holding malformed issues back to planning/ and starting them to issues/.
import type { Issue } from "../../../domain/issues/index.ts";
import type { JobStore } from "../../../domain/jobs/index.ts";
import type { Activity } from "../control/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import type { Workspace } from "../workspace/index.ts";
import { createAdultNotes } from "./adult-notes.ts";
import type { Beginning } from "./index.ts";

export function createCandidates({
  project,
  activity,
  outage,
  workspace,
  store,
  beginning,
}: {
  project: Project;
  activity: Activity;
  outage: Outage;
  workspace: Workspace;
  store: JobStore;
  beginning: Beginning;
}) {
  const { config } = project;
  const { forge, tracker } = outage;
  const { state } = store;
  const noteAdults = createAdultNotes({ project, outage, beginning });
  // hasRequest answers, asked once per issue per run.
  const requested = new Map<number, boolean>();

  // Landed, or approved and waiting on phol: a PR on hold, or a local run on hold.
  function finished(number: number): boolean {
    const job = state.jobs[number];
    return (
      job?.status === "landed" ||
      // With auto-merge on, an approved job with a PR is back from a merge fix and lands again.
      (job?.status === "approved" &&
        (config.landing === "hold" ||
          (!!job.holdReason && job.holdReviewedSha === job.reviewedSha)) &&
        (!!job.pr || !forge.request))
    );
  }
  // Landing by push, finished off whatever the open backlog says: a closure that failed is retried, and a push that reached
  // the base but whose issue left the backlog (closed by the pushed commit) is recorded as landed.
  async function reconcile(issues: Issue[]): Promise<void> {
    if (config.landing !== "push") return;
    for (const job of Object.values(state.jobs)) {
      if (activity.isBusy(job.number)) continue;
      const close = () => forge.closeIssue?.(job.number);
      if (job.status === "landed" && job.closePending) {
        await outage.guarded(`close #${job.number}`, async () => {
          await close()?.();
          store.persist(job, { closePending: undefined });
        });
      } else if (
        (job.status === "approved" || job.status === "landing") &&
        !job.pr &&
        job.reviewedSha &&
        !issues.some((issue) => issue.number === job.number)
      ) {
        await outage.guarded(`reconcile #${job.number}`, async () => {
          const polled = await forge.poll({
            branch: job.branch,
            sha: job.rebuiltSha ?? job.deliveredSha ?? job.reviewedSha!,
            base: job.baseBranch,
          });
          if (polled.state !== "landed") return;
          store.persist(job, { status: "landed", landedByPush: true });
          store.landedThisRun.add(job.number);
        });
      }
    }
  }
  // `preview` (toddler plan) holds no run lock, so it reads only and never closes issues or writes state.
  async function candidates(preview = false): Promise<Issue[]> {
    const issues = await outage.read("fill issues", () => tracker.issues());
    if (!preview) await reconcile(issues);
    if (workspace.sweepPending()) await workspace.sweep(issues);
    await noteAdults(issues);
    const result: Issue[] = [];
    for (const issue of issues) {
      const attention = state.jobs[issue.number]?.attention;
      if (
        activity.isBusy(issue.number) ||
        // Needs attention since this run started: skipped until the next run.
        (attention && attention.at >= beginning.started) ||
        // A base that refused the push would refuse it again: left until the job is reset by hand.
        attention?.reason === "push-refused" ||
        finished(issue.number) ||
        // Its comments read is backing off: it takes no slot until the retry is due.
        outage.backingOff(`comments #${issue.number}`)
      )
        continue;
      // No job yet: skip an issue that already has a request, a closed one included.
      if (!state.jobs[issue.number]) {
        if (!requested.has(issue.number)) {
          // Only an answer is remembered; a failed ask backs off and is asked again.
          const asked = await outage.guarded(
            `hasRequest #${issue.number}`,
            () => forge.hasRequest(tracker.branch(issue.number)),
          );
          if (asked !== undefined) requested.set(issue.number, asked);
        }
        if (requested.get(issue.number) !== false) continue;
      }
      const blocked = await outage.guarded(`blocked #${issue.number}`, () =>
        tracker.blocked(
          issue,
          (number) => state.jobs[number]?.status === "landed",
        ),
      );
      if (blocked === false) result.push(issue);
    }
    return result;
  }

  return { candidates, finished };
}
