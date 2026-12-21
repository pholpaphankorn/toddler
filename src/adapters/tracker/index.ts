// Owns the Tracker and Spec interfaces, the shapes its writes return, and the errors a tracker raises; leaves reading issue files to files/.
import { type Issue } from "../../domain/issues/index.ts";
import type { KnownIssue } from "../../domain/findings/index.ts";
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
// A problem in the local issue files: no retry fixes it.
export class LocalInputError extends Error {
  constructor(cause: unknown) {
    super((cause as Error).message, { cause });
  }
}
// The base a write or read works from. A tracker that keeps issues on the forge never asks for it.
export interface Base {
  branch: string;
  ref: string;
}
export type BaseOf = () => Promise<Base>;
// Asks for a base once and remembers the answer, so a write and its delivery share one forge call.
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  return () => (loaded ??= load());
}
// A host commit on the tracker's side, held by `branch` until the caller lands it.
export interface Commit {
  branch: string;
  sha: string;
}
// How a write landed: the commit the caller delivers, `applied` when the forge made the change itself, or nothing when
// the write changes nothing.
export type Landed = Commit | "applied" | undefined;
// An issue to write for a finding that passed the gate: the issue's title, body fields, labels and links.
export interface NewIssue {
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
// The issue a write filed and the number callers wait on (a decision's follow-up when it has one). `landed` is the file commit
// the caller delivers, or `applied` when the forge filed the issue itself.
export interface FiledIssue {
  number: number;
  landed: (Commit & { file: string }) | "applied";
}
export interface Tracker {
  // Issues toddler may pick, read from this tracker's ref.
  issues(): Promise<Issue[]>;
  // Open issue files without the toddler label: drafts that selection never sees, so the format check can report them.
  drafts(): Promise<Issue[]>;
  // Read issues and specs from this base (the base ref new worktrees start from), never the working tree. A forge reads its own.
  // Files: the branch of each written finding this base holds is deleted, as the base now gives its number and issue.
  readFrom(base: BaseOf): Promise<void>;
  blocked(issue: Issue, done?: (number: number) => boolean): Promise<boolean>;
  comments(issue: Issue): Promise<string[]>;
  // The spec an issue belongs to and the issues blocking it.
  lineage(issue: Issue): Promise<{ spec?: number; blockers: number[] }>;
  // Adult issues with when each was opened, assigned and closed, read from history.
  // `recorded` says which events the timing history already holds for an issue, so a forge skips what it need not fetch.
  adultHistory(
    label: string,
    recorded?: (number: number) => ReadonlySet<string>,
  ): Promise<AdultHistory[]>;
  // Open issues of any label and the closed ones, each with the key read from its body, for the finding dedupe.
  // A closed issue carries when it closed and whether as won't fix.
  knownIssues(): Promise<KnownIssue[]>;
  spec(id: number): Promise<Spec>;
  requestReference(issue: Issue): { ref: string; closes: string };
  // The branch toddler works this issue on.
  branch(number: number): string;
  // Applies approved priority and dependency changes and nothing else; the whole set is checked first and an invalid one changes nothing.
  // Files: the host commit on `base`, held by a branch the caller lands.
  writePlan(changes: PlanChange[], base: BaseOf): Promise<Commit | "applied">;
  // Adds labels and blockers to an issue and replaces its body when given, keeping everything else. Idempotent.
  // Files: the host commit on `base` that applies it, held by a branch the caller lands; nothing when no line changes.
  writeRepair(
    number: number,
    repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
    base: BaseOf,
  ): Promise<Commit | "applied" | undefined>;
  // Files a finding that passed the gate as a new issue. Never twice for one fingerprint.
  // Files: a host commit on `base` held by its branch. Forge: the issue is created through the forge's access.
  writeFinding(
    issue: NewIssue,
    role: string,
    label: "toddler" | "adult",
    base: BaseOf,
  ): Promise<FiledIssue>;
  // Closes the follow-up of each decision a person closed as won't fix; returns the numbers closed.
  closeWontfixFollowUps(role?: string): Promise<number[]>;
  // Drops a written finding's branch so its number is free to take again.
  discardFinding(branch: string): Promise<void>;
  markFindingPending(branch: string, pending: boolean): Promise<void>;
  // The SHA to deliver for reviewedSha: a host commit that closes the issue, or undefined when the request's merge closes it.
  // Throws CloseRefused when the issue file is not a real file in the repository.
  close(number: number, reviewedSha: string): Promise<string | undefined>;
}
export * from "./plan-apply.ts";
export * from "./files/index.ts";
export * from "./forge-finding.ts";
export { trackerFacts, type IssueSource } from "./facts.ts";
