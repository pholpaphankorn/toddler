// Owns the text a finding becomes: the body of a forge issue or of an issue file, in the two layouts those files use. Leaves labels, numbers, frontmatter and the fingerprint marker to each tracker.
import {
  DECISION_MARKER,
  decisionText,
  findingNotes,
} from "../../domain/findings/index.ts";
import type { NewIssue } from "./index.ts";

// `issue` lays the body out as a forge issue; `file` as an issue file, whose sections sit under "What to build".
export function findingText(issue: NewIssue, layout: "issue" | "file"): string {
  const steps = issue.steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const acceptance = `## Acceptance criteria\n\n${issue.acceptance.map((a) => `- [ ] ${a}`).join("\n")}`;
  const notes = findingNotes(issue);
  if (layout === "issue")
    return [
      `## Steps to reproduce\n\n${steps}`,
      `## Expected\n\n${issue.expected}`,
      `## Actual\n\n${issue.actual}`,
      acceptance,
      ...(issue.decision
        ? [DECISION_MARKER, decisionText(issue.decision)]
        : []),
      ...notes,
    ].join("\n\n");
  return [
    `## What to build\n\n${issue.decision ? `${DECISION_MARKER}\n\n` : ""}### Steps to reproduce\n\n${steps}\n\n### Expected\n\n${issue.expected}\n\n### Actual\n\n${issue.actual}`,
    ...(issue.decision ? [decisionText(issue.decision)] : []),
    acceptance,
    [...notes, ""].join("\n\n"),
  ].join("\n\n");
}
