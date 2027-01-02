// Owns job and state records, loading and saving state.json, and attention errors. Leaves running jobs to other files.
import type { Plan } from "./plan-record.ts";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import type { Provider } from "../config/index.ts";
import type { ReviewReport } from "../review/index.ts";

export interface Job {
  number: number;
  branch: string;
  baseBranch: string;
  baseSha: string;
  // The newest base a merge fix round merged in; the landed size is measured against it, not the older baseSha.
  sizeBase?: string;
  // The spec this issue belongs to, noted when work starts.
  spec?: number;
  status: "implementation" | "review" | "approved" | "landing" | "landed";
  reviewRounds: number;
  // Stage failures since a stage last passed or a run retried the issue.
  failedStages?: number;
  mergeFixRounds: number;
  mergeFix?: {
    trigger: "conflict" | "ci-failed" | "verify";
    base?: string;
    // The proven host chain last pushed on a forge; the round fast-forwards to it first.
    from?: string;
    checks?: { name: string; link: string; tail?: string }[];
    output?: string;
  };
  attention?: {
    reason:
      | "stage-failed"
      | "review-cap"
      | "merge-fix-cap"
      | "review-required"
      | "request-closed"
      | "auto-merge-off"
      | "landing-stuck"
      | "refused"
      // Landing by push, turned down by the base: not retried until the job is reset by hand.
      | "push-refused";
    detail: string;
    log?: string;
    at: string;
  };
  // The provider whose implementation stage last succeeded; sticky while it has quota.
  implementer?: Provider;
  implementationSha?: string;
  verification?: string;
  // Set once a landed job's worktrees, branches and refs have been deleted.
  cleaned?: boolean;
  feedback?: string[];
  // What the last implementation stage got wrong (uncommitted paths, output tail).
  implementerNote?: string;
  reviewedSha?: string;
  // Last SHA handed to a forge's deliver (reviewedSha or proven host commits on it).
  deliveredSha?: string;
  // The rebuilt commit a push with a merge method last pushed; it is not on reviewedSha, so landing is polled with it.
  rebuiltSha?: string;
  reviewer?: Provider;
  reviewerModel?: string;
  report?: ReviewReport;
  pr?: string;
  holdReason?: string;
  holdReviewedSha?: string;
  // Landed by a push to the base: the issue branch was never published, so cleanup leaves a remote one of that name alone.
  landedByPush?: boolean;
  // Landed by push, but closing the forge issue has not gone through yet.
  closePending?: boolean;
}
export interface State {
  repository: string;
  jobs: Record<number, Job>;
  droppedFindings?: number;
  // The queue plan a person accepted, kept so a continued run uses it without asking again.
  approvedPlan?: {
    key: string;
    plan: Plan;
    // Fingerprint of the planner inputs it was made from; an unchanged one lets a resumed run keep the plan.
    inputs?: string;
  };
  // ISO time the last finder session ended, so the next one can tell which specs landed since.
  lastFinderSession?: string;
  // ISO time the last baseline testing session started, for one a night.
  lastBaselineSession?: string;
  // Landed jobs a testing session has already looked at.
  testedLanded?: number[];
  // Dropped by the replay gate: no repro command, or a repro that passed on a replay.
  droppedNoRepro?: number;
  droppedFlaky?: number;
  // Not filed: an open issue in the same role has a near title.
  nearDuplicates?: { role: string; title: string; of: number }[];
  // Findings that passed the gate but wait for a cap or the open-issue limit, in the order found.
  heldFindings?: import("../findings/index.ts").Candidate[];
  // Scanner alert keys the security loop has already met, so only new ones start a session.
  securitySeen?: string[];
  // Commit the security loop last looked at, to find changes to sensitive paths.
  securityCommit?: string;
  // ISO time of the last weekly threat-model session.
  lastThreatModel?: string;
  // ISO time of the last weekly red-team exercise.
  lastRedTeam?: string;
  // ISO time the last refactoring review started.
  lastRefactoring?: string;
  // Landed jobs a refactoring review has already counted.
  refactoredLanded?: number[];
  // When each finding was written, for the cap windows.
  filedFindings?: import("../findings/index.ts").Filed[];
}

export function loadState(path: string, repository: string): State {
  if (!existsSync(path)) return { repository, jobs: {} };
  const state = JSON.parse(readFileSync(path, "utf8"));
  if (state.repository !== repository || !state.jobs)
    throw new Error("State belongs to another repository or is invalid");
  return state;
}
export function saveState(path: string, state: State): void {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(`${path}.tmp`, path);
}

// Work that needs a human (or a fresh run) before it can go on; the implement-review loop records it on the job.
export class AttentionError extends Error {
  reason: NonNullable<Job["attention"]>["reason"];
  log?: string;
  constructor(
    reason: NonNullable<Job["attention"]>["reason"],
    message: string,
    log?: string,
  ) {
    super(message);
    this.reason = reason;
    this.log = log;
  }
}

// The jobs of a run, shared by its steps and Landing: holds them, saves a change, and remembers what landed this run.
// It holds no rules about which status follows which.
export class JobStore {
  state: State;
  save: () => void;
  landedThisRun = new Set<number>();
  constructor(state: State, save: () => void) {
    this.state = state;
    this.save = save;
  }
  persist(job: Job, changes: Partial<Job>): void {
    const previous = { ...job };
    Object.assign(job, changes);
    try {
      this.save();
    } catch (error) {
      for (const key of Object.keys(job)) Reflect.deleteProperty(job, key);
      Object.assign(job, previous);
      throw error;
    }
  }
}
export * from "./plan-record.ts";
