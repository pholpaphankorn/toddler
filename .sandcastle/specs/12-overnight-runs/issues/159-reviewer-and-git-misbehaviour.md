---
title: Reviewer and git misbehaviour re-runs instead of parking
labels: []
blocked_by: [157]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Agent misbehaviour that today parks an issue gets fixed up and re-run, each counting toward `failedStages`:
- Files a reviewer leaves uncommitted are discarded to the reviewed head and its verdict is used as normal.
- A reviewer that moved commits has the branch reset to the reviewed head, and the review re-runs with "do not commit; report findings only".
- An unparseable review report re-runs the review with the required format and the parse error.
- An agent that switched branches has the assigned branch checked out again, and the stage re-runs with a note.
- A failing merge fix check starts another merge fix round with the failed check as the note.
- Git in an issue's worktree that fails because the agent broke its state costs one stage failure: the worktree is removed and recreated from the branch. It does not end the run.

## Acceptance criteria

- [ ] One Runner scenario per bullet, each ending with the issue landed (or at the merge-fix cap where that applies)
- [ ] A reviewer's moved commits never reach the landed branch
- [ ] A broken worktree is recreated from the branch and the run carries on
- [ ] Each counts toward `failedStages`
