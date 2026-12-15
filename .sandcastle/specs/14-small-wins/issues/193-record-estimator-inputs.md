---
title: Record outcomes, tokens, the issue as picked, change size, run spans and adult claims in the timing history
labels: [toddler]
blocked_by: [191]
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build
Extend issue 191's timing history so a later estimator can learn from it, without parsing logs.

## Acceptance criteria
- [ ] Each stage-end line carries its outcome (passed, failed with reason, approved, changes requested, needs attention) and its review round or merge fix round with trigger.
- [ ] Each stage-end line carries tokens and context size when the provider reports them.
- [ ] The picked line carries a hash of the issue's title and body, its labels, spec, blockers, base commit and toddler version.
- [ ] The landed line carries files changed, lines added and lines removed against the base.
- [ ] A run writes run-start and run-end lines, and start and end lines for sleeping, offline, verify and host merge (with result).
- [ ] Adult issues on every tracker record opened, claimed and closed. On the files tracker these come from the issue file's git history. Claimed is the first of: assignee set, an agent session mentioning the issue, or a commit on its branch.
- [ ] When an adult issue closes, toddler records its active time and which source gave it. Sources, in order: Claude Code and Codex session timestamps for this repository that mention the issue, summing gaps under 15 minutes; commits on its branch, as sessions split at 2-hour gaps; or claim to close. No person is asked to log time.
- [ ] Toddler reads session timestamps only when the project allows it. toddler setup asks once, and toddler keeps timestamps, never session content.
- [ ] Each line carries a schema version.
- [ ] Tests read the new lines back from a fake run and a fake adult issue history.
