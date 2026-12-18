// Owns the Tracker and Spec interfaces and the errors a tracker raises; leaves reading issue files to files.ts.
import { type Issue } from "../issues/index.ts";
import type { KnownIssue } from "../findings/index.ts";
import type { PlanChange } from "./plan-apply.ts";
export interface AdultHistory {
  number: number;
  opened?: number;
  assigned?: number;
  closed?: number;
}
// A close the host refuses: the issue file is not a real file inside the repository.
export class CloseRefused extends Error {}
export interface Spec {
  id: number;
  title: string;
  body: string;
  issues: { number: number; title: string; state: "open" | "closed" }[];
}
// A finding that passed the gate, ready to become an issue.
export interface Finding {
  title: string;
  steps: string[];
  expected: string;
  actual: string;
  acceptance: string[];
  // Written into the body so a later dedupe reads the key back.
  fingerprint?: { role: string; rule: string; file: string; symbol: string };
  // The closed issue this finding is a regression of; the body links it.
  regressionOf?: number;
  // Numbers of issues that must land first; the work issue waits on each.
  blockedBy?: number[];
  // Set on an undecided askBefore finding: written as an adult decision issue plus a blocked toddler follow-up.
  decision?: { question: string; options: string[]; recommendation: string };
}
// Where a written finding sits: its issue number and the host commit that holds the file.
export interface WrittenFinding {
  number: number;
  file: string;
  sha: string;
  // The branch that holds the commit until it lands.
  branch: string;
}
export interface Tracker {
  // Applies approved priority and dependency changes and nothing else; the whole set is checked first and an invalid one changes nothing.
  applyPlan?(changes: PlanChange[]): Promise<void>;
  // File trackers keep issues in git: the same change set as a host commit on `base`, held by a branch the caller lands.
  writePlan?(
    changes: PlanChange[],
    base: string,
  ): Promise<{ branch: string; sha: string; issue: number }>;
  issues(): Promise<Issue[]>;
  // Read issues and specs from this git ref (the base ref new worktrees start from), never the working tree.
  readFrom?(ref: string): void;
  blocked(issue: Issue, done?: (number: number) => boolean): Promise<boolean>;
  comments(issue: Issue): Promise<string[]>;
  // The spec an issue belongs to and the issues blocking it, when the tracker knows them without asking.
  lineage?(
    issue: Issue,
  ):
    | { spec?: number; blockers: number[] }
    | Promise<{ spec?: number; blockers: number[] }>;
  // Adult issues with when each was opened, assigned and closed, read from history.
  // `recorded` says which events the timing history already holds for an issue, so a forge skips what it need not fetch.
  adultHistory?(
    label: string,
    recorded?: (number: number) => ReadonlySet<string>,
  ): Promise<AdultHistory[]>;
  // Open issues of any label and the closed ones, each with the key read from its body, for the finding dedupe.
  // A closed issue carries when it closed and whether as won't fix.
  knownIssues?(): Promise<KnownIssue[]>;
  spec(id: number): Promise<Spec>;
  requestReference(issue: Issue): { ref: string; closes: string };
  // The branch toddler works this issue on.
  branch(number: number): string;
  // Writes a finding that passed the gate as a new issue on a branch for the host to land; none on a forge tracker.
  writeFinding?(
    finding: Finding,
    role: string,
    label: "toddler" | "adult",
    base: string,
  ): Promise<WrittenFinding>;
  // Creates a finding as a labelled forge issue through the host's forge access; no file changes. Never twice for one fingerprint.
  createFinding?(
    finding: Finding,
    role: string,
    label: "toddler" | "adult",
  ): Promise<{ number: number; followUp?: number }>;
  // Open issues that lack the toddler label, which `issues()` leaves out; only the files tracker keeps them (forges list by label).
  drafts?(): Promise<Issue[]>;
  // The host's commit on `base` that applies a format-only repair to the issue's file, held by a branch the caller lands; undefined when nothing changes. For trackers that read issues from the base branch.
  writeRepair?(
    number: number,
    repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
    base: string,
  ): Promise<{ branch: string; sha: string } | undefined>;
  // Writes a format-only repair through the tracker: labels and body are added to, `blockedBy` lists issues added as blockers. Everything else on the issue is left as it is. Idempotent.
  repairIssue?(
    number: number,
    repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
  ): Promise<void>;
  // Closes the follow-up of each decision a person closed as won't fix; returns the numbers closed.
  closeWontfixFollowUps?(role?: string): Promise<number[]>;
  // Drops a written finding's branch so its number is free to take again.
  discardFinding?(branch: string): Promise<void>;
  markFindingPending?(branch: string, pending: boolean): Promise<void>;
  // The SHA to deliver for reviewedSha: a host commit that closes the issue, or undefined when the request's merge closes it.
  // Throws CloseRefused when the issue file is not a real file in the repository.
  close(number: number, reviewedSha: string): Promise<string | undefined>;
}
// A problem in the local issue files: no retry fixes it.
export class LocalInputError extends Error {
  constructor(cause: unknown) {
    super((cause as Error).message, { cause });
  }
}
export * from "./plan-apply.ts";
export * from "./files.ts";
export * from "./forge-finding.ts";
export { trackerFacts, type IssueSource } from "./facts.ts";
