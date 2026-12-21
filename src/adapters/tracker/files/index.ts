// Owns the local-files tracker: the issue and spec files in the repo, read from the working tree or a base ref, and the host's commits on the base; leaves each job to its own file here.
import type { Command } from "../../../infrastructure/utils/index.ts";
import { command } from "../../../infrastructure/utils/index.ts";
import {
  readFollowUp,
  type KnownIssue,
} from "../../../domain/findings/index.ts";
import { byPriority, type Issue } from "../../../domain/issues/index.ts";
import type { PlanChange } from "../plan-apply.ts";
import {
  LocalInputError,
  type AdultHistory,
  type BaseOf,
  type Commit,
  type FiledIssue,
  type NewIssue,
  type Spec,
  type Tracker,
} from "../index.ts";
import { adultHistory } from "./history.ts";
import { closeIssue } from "./close.ts";
import {
  discardFinding as discard,
  dropLandedFindings,
  markPending,
  writeFinding,
} from "./finding.ts";
import { knownIssues } from "./known.ts";
import { writePlan as commitPlan } from "./plan.ts";
import { writeRepair as commitRepair } from "./repair.ts";
import { readSpec } from "./spec.ts";
import { gitIn } from "./commit.ts";
import { localIssue, type IssueFile } from "./issue-file.ts";
import { specFiles } from "./source.ts";

export { localIssue, type IssueFile } from "./issue-file.ts";

export class FilesTracker implements Tracker {
  private open = new Map<number, IssueFile>();
  private specOf = new Map<number, number | undefined>();
  private root: string;
  private git: Command;
  private ref?: string;
  private issueLabel: string;
  private adultLabel: string;
  constructor(
    root: string,
    git: Command = command,
    issueLabel: string = "toddler",
    adultLabel: string = "adult",
  ) {
    this.root = root;
    this.git = git;
    this.issueLabel = issueLabel;
    this.adultLabel = adultLabel;
  }
  private get host() {
    return { root: this.root, git: this.git };
  }
  private get at() {
    return { root: this.root, git: this.git, ref: this.ref };
  }
  // Read issues and specs from this base: the commit it names, never the working tree. The branches of findings this
  // commit holds go: it gives their numbers and issues from now on.
  async readFrom(base: BaseOf): Promise<void> {
    this.ref = await gitIn(this.git, this.root)(
      "rev-parse",
      (await base()).ref,
    );
    await dropLandedFindings(this.host, this.ref);
  }
  async discardFinding(branch: string): Promise<void> {
    await discard(this.host, branch);
  }
  async markFindingPending(branch: string, pending: boolean): Promise<void> {
    await markPending(this.host, branch, pending);
  }
  async writeFinding(
    issue: NewIssue,
    role: string,
    label: "toddler" | "adult",
    base: BaseOf,
  ): Promise<FiledIssue> {
    return writeFinding(
      {
        ...this.host,
        issueLabel: this.issueLabel,
        adultLabel: this.adultLabel,
      },
      issue,
      role,
      label,
      base,
    );
  }
  async issues(): Promise<Issue[]> {
    try {
      return await this.read();
    } catch (error) {
      throw new LocalInputError(error);
    }
  }
  private async read(): Promise<Issue[]> {
    const parsed = await Promise.all(
      (await specFiles(this.at))
        .filter(([file]) => /^[^/]+\/issues\/[^/]+\.md$/.test(file))
        .map(async ([file, text]) => localIssue(file, await text())),
    );
    const seen = new Set<number>();
    for (const issue of parsed) {
      if (seen.has(issue.number))
        throw new Error(
          `.sandcastle/specs: more than one file for issue ${issue.number}`,
        );
      seen.add(issue.number);
    }
    // A decision closed as won't fix closes its follow-up: that issue is no longer picked or waited on.
    const wontfix = new Set(
      parsed
        .filter((issue) => issue.closed && issue.labels.includes("wontfix"))
        .map((issue) => issue.number),
    );
    for (const issue of parsed) {
      const decision = readFollowUp(issue.body);
      if (decision !== undefined && wontfix.has(decision)) issue.closed = true;
    }
    // Closed files keep their spec: a landed issue is closed, and its spec is still wanted.
    this.specOf = new Map(
      parsed.map((issue) => [
        issue.number,
        Number(/^(\d+)-/.exec(issue.file)?.[1]) || undefined,
      ]),
    );
    this.open = new Map(
      parsed
        .filter((issue) => !issue.closed)
        .map((issue) => [issue.number, issue]),
    );
    // Unlabelled open files are drafts: never picked, but still in this.open as blockers.
    return [...this.open.values()]
      .filter((issue) => issue.labels.includes(this.issueLabel))
      .map(({ number, title, body, labels, priority }) => ({
        number,
        title,
        body,
        labels,
        ...(priority === undefined ? {} : { priority }),
      }))
      .sort(byPriority);
  }
  // Open issue files without the toddler label: drafts that selection never sees, so the format check can report them.
  async drafts(): Promise<Issue[]> {
    await this.issues();
    return [...this.open.values()]
      .filter((issue) => !issue.labels.includes(this.issueLabel))
      .sort((a, b) => a.number - b.number)
      .map(({ number, title, body, labels }) => ({
        number,
        title,
        body,
        labels,
      }));
  }
  async writeRepair(
    number: number,
    repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
    base: BaseOf,
  ): Promise<Commit | undefined> {
    return commitRepair(this.host, number, repair, base);
  }
  async writePlan(changes: PlanChange[], base: BaseOf): Promise<Commit> {
    return commitPlan(this.host, changes, base);
  }
  async knownIssues(): Promise<KnownIssue[]> {
    return knownIssues(this.at);
  }
  async blocked(
    issue: Issue,
    done: (number: number) => boolean = () => false,
  ): Promise<boolean> {
    return (
      this.open
        .get(issue.number)
        ?.blockedBy.some((number) => this.open.has(number) && !done(number)) ??
      false
    );
  }
  async lineage(issue: Issue) {
    const found = this.open.get(issue.number);
    return {
      spec: this.specOf.get(issue.number),
      blockers: found?.blockedBy ?? [],
    };
  }
  async adultHistory(
    label: string,
    recorded?: (number: number) => ReadonlySet<string>,
  ): Promise<AdultHistory[]> {
    return adultHistory(this.at, label, recorded);
  }
  async comments(_issue: Issue): Promise<string[]> {
    return [];
  }
  async closeWontfixFollowUps(): Promise<number[]> {
    // A decision closed as won't fix is read as closed in issues(); there is no forge request to close.
    return [];
  }
  async spec(id: number): Promise<Spec> {
    return readSpec(this.at, id);
  }
  requestReference(issue: Issue) {
    return { ref: `local issue ${issue.number}`, closes: "" };
  }
  branch(number: number) {
    return `toddler/local-${number}`;
  }
  async close(
    number: number,
    reviewedSha: string,
  ): Promise<string | undefined> {
    return closeIssue(this.host, number, reviewedSha);
  }
}
