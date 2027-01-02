// Owns working one issue in its slot: taking it up as a job, recording the pick, running its stages in order up to approval, and trying again after a full disk. Leaves each stage to implement.ts and review.ts, a failure to attend.ts, the estimate to estimates/ and landing to land.ts.
import { createHash } from "node:crypto";
import type { Issue } from "../../../domain/issues/index.ts";
import type { Job } from "../../../domain/jobs/index.ts";
import { toddlerVersion } from "../../../domain/timing/index.ts";
import { estimateIssue } from "../../estimates/index.ts";
import type { Reservation } from "../../scheduler/index.ts";
import { attend } from "./attend.ts";
import { implement } from "./implement.ts";
import { context } from "./prompts.ts";
import type { IssueRun } from "./record.ts";
import { review } from "./review.ts";
import type { Turn } from "./turn.ts";

export async function work(
  run: IssueRun,
  issue: Issue,
  baseBranch: string,
  // Where a new job starts; default: the forge's base of the branch.
  baseRef?: string,
  // The reservation made for the first stage; released when unused.
  first?: Reservation,
): Promise<void> {
  const { workspace } = run;
  try {
    await workOnce(run, issue, baseBranch, baseRef, first);
  } catch (error) {
    if (!(await workspace.isDiskFailure(error))) throw error;
    first?.release();
    if (await workspace.recover(error))
      await work(run, issue, baseBranch, baseRef);
  }
}
async function workOnce(
  run: IssueRun,
  issue: Issue,
  baseBranch: string,
  baseRef?: string,
  first?: Reservation,
): Promise<void> {
  await run.workspace.waitForDisk();
  if (run.control.stopped) {
    first?.release();
    return;
  }
  const known = run.store.state.jobs[issue.number];
  // Saved mid-stage by an earlier run with no pause recorded: a dead run. Its first stage here aborts what was left half-done; a paused job keeps its worktree as the agent left it.
  const resumed = !!known && !known.attention && !run.retried.has(issue.number);
  const job = known ?? (await makeJob(run, issue, baseBranch, baseRef));
  await recordPick(run, issue, job, first);
  const turn: Turn = { run, issue, job, first, resumed };
  // Ends at approved; start.ts then hands the job to landing, outside the slot.
  try {
    await attend(run, issue, job, () => runStages(turn));
  } finally {
    turn.first?.release();
  }
}

async function makeJob(
  run: IssueRun,
  { number }: Issue,
  baseBranch: string,
  baseRef?: string,
): Promise<Job> {
  const { project, outage, store, backlog } = run;
  const { jobs } = store.state;
  // Asks again after a failure, however long it takes.
  const forgeBase = () =>
    outage.guarded(
      `base #${number}`,
      () => outage.forge.base(baseBranch),
      true,
    );
  const job: Job = {
    number,
    branch: outage.tracker.branch(number),
    baseBranch,
    baseSha: await project.git([
      "rev-parse",
      baseRef ?? (await forgeBase())!.ref,
    ]),
    status: "implementation",
    reviewRounds: 0,
    failedStages: 0,
    mergeFixRounds: 0,
  };
  jobs[number] = job;
  try {
    store.save();
  } catch (error) {
    delete jobs[number];
    throw error;
  }
  backlog.jobMade(number);
  return job;
}
// Notes the issue in the timing history as it was when picked, with an estimate of how long it takes.
async function recordPick(
  run: IssueRun,
  issue: Issue,
  job: Job,
  first?: Reservation,
): Promise<void> {
  const { project, control, outage, agents, store, backlog } = run;
  const { config, timing } = project;
  const lineage = await backlog.lineage(issue);
  if (lineage.spec !== undefined && job.spec !== lineage.spec) {
    job.spec = lineage.spec;
    store.save();
  }
  const spec =
    lineage.spec === undefined
      ? undefined
      : await outage.tracker.spec(lineage.spec).catch(() => undefined);
  if (!timing) return;
  timing.pick(issue.number, {
    issueHash: createHash("sha256")
      .update(`${issue.title}\0${issue.body ?? ""}`)
      .digest("hex"),
    issueText: `${issue.title}\n${issue.body ?? ""}`,
    labels: issue.labels,
    ...lineage,
    ...(spec && { specText: `${spec.title}\n${spec.body}` }),
    baseSha: job.baseSha,
    version: toddlerVersion(),
  });
  try {
    await estimateIssue(
      {
        config,
        scheduler: agents.scheduler,
        stages: agents.stages,
        stopping: control.stopping,
      },
      timing,
      issue,
      job.baseSha,
    );
  } catch (error) {
    first?.release();
    throw error;
  }
}

// Implementation and review in turn until the job is approved, needs a person or gives its slot back.
async function runStages(turn: Turn): Promise<void> {
  const { run, issue, job } = turn;
  const { control, outage, workspace, agents } = run;
  const issueContext = await context(outage, issue, job);
  if (issueContext === undefined) return; // The run loop wakes when the backoff ends.
  while (
    !control.stopped &&
    (job.status === "implementation" || job.status === "review")
  ) {
    await outage.waitOnline();
    if (control.stopped) return;
    await workspace.waitForDisk();
    if (control.stopped) return;
    await agents.scheduler.refresh();
    if (
      job.status === "implementation" &&
      !(await implement(turn, issueContext))
    )
      return;
    // A passed implementation goes straight to its review.
    if (job.status === "review" && !(await review(turn, issueContext))) return;
  }
}
