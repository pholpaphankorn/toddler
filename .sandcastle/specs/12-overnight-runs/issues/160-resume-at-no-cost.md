---
title: A job resumed after a dead run costs nothing
labels: []
blocked_by: [157]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

A job left mid-stage by a dead run resumes at its saved status and the interrupted stage does not count toward `failedStages`. A merge, rebase or cherry-pick the host left in progress in a worktree is aborted and redone before the resumed step, so a crash mid-merge doesn't end the next run.

## Acceptance criteria

- [ ] Runner scenario: a job saved mid-stage resumes with `failedStages` unchanged and lands
- [ ] Runner scenario on a real git worktree: a half-done merge (and rebase) is aborted and the step redone; the run does not end
