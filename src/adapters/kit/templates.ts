// Owns the spec and issue templates; leaves the agent-file block and writing files to other kit files.
import type { Config } from "../../domain/config/index.ts";

const body = `## Problem Statement

<The problem the user faces, from their perspective.>

## Solution

<The solution, from the user's perspective.>

## User Stories

1. As a <actor>, I want <feature>, so that <benefit>

## Implementation Decisions

- <Modules built or changed, their interfaces, contracts, architectural choices. No file paths or code snippets, except a prototype snippet that states a decision better than prose.>

## Testing Decisions

- <What a good test checks (external behaviour only), which modules are tested, prior art in the repo.>

## Out of Scope

- <What this spec does not cover.>

## Further Notes

<Anything else.>
`;
const work = `## What to build

<The end-to-end behaviour this issue makes work, from the user's perspective: one thin vertical slice, demoable on its own, sized for one fresh agent session. Not a layer-by-layer list; no file paths or code snippets.>

## Acceptance criteria

- [ ] <Criterion the reviewer can verify>
- [ ] <Criterion>
`;

// Shaped as Prettier formats Markdown (a blank line after the front matter and after the leading
// comment): a repo's `prettier --check .` reads .sandcastle/templates/ unless it ignores that
// folder, and setup would undo a `prettier --write` there on its next run.
/** The configured tracker's spec and issue templates, with the configured label names written in. */
export function templates(config: Config): { spec: string; issue: string } {
  const code = (label: string) => `\`${label}\``;
  const hold = config.blockedLabels.length
    ? ` ${config.blockedLabels.map(code).join(" or ")} holds it back.`
    : "";
  const labels = `Add ${code(config.parallelLabel)} if it can run beside other issues.${hold} Add ${code(config.adultLabel)} when a person, not toddler, should do it: toddler never picks it.`;
  const picked = `Use the ${code(config.issueLabel)} label where to-tickets says ready-for-agent: only ${code(config.issueLabel)} issues are picked up. ${labels}`;
  const plain = `Publish as a plain issue WITHOUT the ${code(config.issueLabel)} label (toddler would try to build it), and no ready-for-agent label:`;
  if (config.issues === "files")
    return {
      spec: `<!-- toddler spec template (files tracker), shaped like the to-spec skill. Delete this comment.
Save as .sandcastle/specs/<n>-<slug>/spec.md (<n> = next free spec number). The spec is never built; its issues are, as files in issues/ beside it. -->

# <Spec title>

${body}`,
      issue: `---
title: <Issue title>
labels: [${config.issueLabel}]
blocked_by: []
parent: <spec n>
status: open
---

<!-- toddler issue template (files tracker), shaped like the to-tickets issue template. Delete this comment.
- Save as .sandcastle/specs/<spec n>-<slug>/issues/<n>-<slug>.md. <n> is unique across ALL specs: highest issue number under .sandcastle/specs/ plus one. Write blockers first.
- Blockers go in \`blocked_by\` (issue numbers), not a "Blocked by" section. toddler sets \`status: closed\` when the work lands.
- Only files labelled ${code(config.issueLabel)} are picked up; remove it to keep the issue a draft. In \`labels\`: replace it with ${code(config.adultLabel)} when a person must do it, and toddler never picks it. Add ${code(config.parallelLabel)} if it can run beside other issues.${hold} -->

## Parent

[<Spec title>](../spec.md)

${work}`,
    };
  if (config.forge === "gitlab")
    return {
      spec: `<!-- toddler spec template (GitLab), shaped like the to-spec skill. Delete this comment.
${plain}
  glab issue create --repo <group/project> --title "<Spec title>" --description "$(cat <this file>)"
Its issues point back with a \`Spec:\` line (see issue.md). -->

${body}`,
      issue: `<!-- toddler issue template (GitLab), shaped like the to-tickets issue template. Delete this comment.
${picked}
Publish blockers first: glab issue create --repo <group/project> --title "<Issue title>" --label ${config.issueLabel} --description "$(cat <this file>)"
toddler reads the \`Spec:\` and \`Blocked by:\` lines as written: exactly one \`Spec:\` line; \`Blocked by:\` lists iids comma-separated, and the whole section goes when there are none. -->

## Parent

Spec: #<spec iid>

${work}
## Blocked by

Blocked by: #<iid>, #<iid>
`,
    };
  return {
    spec: `<!-- toddler spec template (GitHub), shaped like the to-spec skill. Delete this comment.
${plain}
  gh issue create --repo <owner/repo> --title "<Spec title>" --body-file <this file>
Its issues become sub-issues of it (see issue.md). -->

${body}`,
    issue: `<!-- toddler issue template (GitHub), shaped like the to-tickets issue template. Delete this comment.
${picked}
Publish blockers first, then for each issue:
  n=$(gh issue create --repo <owner/repo> --title "<Issue title>" --label ${config.issueLabel} --body-file <this file> | grep -o '[0-9]*$')
  gh api -X POST repos/<owner/repo>/issues/<spec n>/sub_issues -F sub_issue_id=$(gh api repos/<owner/repo>/issues/$n --jq .id)
  gh api -X POST repos/<owner/repo>/issues/$n/dependencies/blocked_by -F issue_id=$(gh api repos/<owner/repo>/issues/<blocker n> --jq .id)
Blockers are native edges, so there is no "Blocked by" section. -->

## Parent

#<spec n>

${work}`,
  };
}
