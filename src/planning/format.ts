// Owns the issue-format gate before selection: what makes an issue malformed, which proposed repairs the host may apply, and the adult issue that asks for missing intent. Leaves running the planner and tracker writes to the caller.
import { createHash } from "node:crypto";
import { findingKey } from "../findings/index.ts";
import type { Issue } from "../issues/index.ts";
import type { Finding } from "../tracker/index.ts";

// A correction the role proposes. Only the issue label and an append-only body change can be applied.
export interface Repair {
  issue: number;
  body?: string;
  addLabels?: string[];
}

export interface Malformed {
  issue: number;
  problems: string[];
}

interface Labels {
  issueLabel: string;
  adultLabel: string;
}

const section = (body: string, name: string) =>
  new RegExp(`^##\\s+${name}\\s*$`, "im").test(body);

const labelProblem = (config: Labels) =>
  `missing required label \`${config.issueLabel}\``;

// Problems that only a person can fix by saying what is wanted; a missing label is reported, never asked about.
export function intentProblems(item: Malformed, config: Labels): string[] {
  return item.problems.filter((p) => p !== labelProblem(config));
}

// Shape problems in an issue, by the issue template: a title, the template's sections, a checklist and the toddler label.
export function problems(issue: Issue, config: Labels): string[] {
  const body = issue.body ?? "";
  const found: string[] = [];
  if (!issue.title.trim()) found.push("missing title");
  if (!issue.labels.includes(config.issueLabel))
    found.push(labelProblem(config));
  if (!body.trim()) found.push("empty body");
  else {
    if (
      !section(body, "What to build") &&
      !(section(body, "Expected") && section(body, "Actual"))
    )
      found.push("missing `## What to build` section");
    if (!section(body, "Acceptance criteria"))
      found.push("missing `## Acceptance criteria` section");
    else if (!/^\s*[-*]\s+\[[ xX]\]\s+\S/m.test(body))
      found.push("acceptance criteria has no `- [ ]` checklist item");
  }
  return found;
}

// Issues that fail the check, reported before anything is selected. Adult issues are a person's, so they are not checked.
export function malformed(issues: Issue[], config: Labels): Malformed[] {
  return issues
    .filter((i) => !i.labels.includes(config.adultLabel))
    .map((i) => ({ issue: i.number, problems: problems(i, config) }))
    .filter((m) => m.problems.length);
}

// Added lines may only be blank or template headings; any other text could be invented intent.
function addsIntent(original: string, body: string): boolean {
  const rest = body.replace(original, "");
  return rest
    .split("\n")
    .some(
      (l) =>
        l.trim() &&
        !/^## (Parent|What to build|Acceptance criteria)$/.test(l.trim()),
    );
}

// A repair is applied only when it is format-only: it adds nothing but the issue label, keeps the whole original body verbatim, and leaves the issue well-formed. Anything else would guess intent.
export function safeRepair(
  issue: Issue,
  repair: Repair,
  config: Labels,
): Repair | undefined {
  const addLabels = [...new Set(repair.addLabels ?? [])];
  if (addLabels.some((l) => l !== config.issueLabel)) return undefined;
  const original = issue.body ?? "";
  if (
    repair.body !== undefined &&
    (!original.trim() || !repair.body.includes(original))
  )
    return undefined;
  if (repair.body !== undefined && addsIntent(original, repair.body))
    return undefined;
  const after: Issue = {
    ...issue,
    body: repair.body ?? original,
    labels: [...issue.labels, ...addLabels],
  };
  if (problems(after, config).length) return undefined;
  return {
    issue: issue.number,
    ...(repair.body === undefined ? {} : { body: repair.body }),
    ...(addLabels.length ? { addLabels } : {}),
  };
}

// One adult issue per malformed issue and problem set; it asks, and never guesses, what the issue should say.
export function intentQuestion(
  item: Malformed,
  previous?: number,
): {
  finding: Finding;
  key: string;
} {
  const fingerprint = {
    role: "planning",
    rule: "issue-format",
    file: `issue-${item.issue}`,
    symbol:
      createHash("sha1")
        .update(item.problems.join("\n"))
        .digest("hex")
        .slice(0, 12) + (previous === undefined ? "" : `-${previous}`),
  };
  return {
    key: findingKey(fingerprint),
    finding: {
      title: `Clarify intent for malformed issue #${item.issue}`,
      steps: [],
      expected: `Issue #${item.issue} states what to build and how to check it.`,
      actual: `Issue #${item.issue} is malformed and toddler cannot repair it without guessing what is wanted:\n${item.problems.map((p) => `- ${p}`).join("\n")}`,
      acceptance: [
        `Edit issue #${item.issue} to say what to build and its acceptance criteria, then close this issue.`,
      ],
      ...(previous === undefined ? {} : { regressionOf: previous }),
      fingerprint,
    },
  };
}
