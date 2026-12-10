---
title: Start-up sweep and low-disk wait
labels: []
blocked_by: [156, 163, 172]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

At start, once the lock check shows no live run, toddler sweeps: every verify worktree and branch, and the worktrees and branches of issues landed, closed or no longer in the backlog, then `git worktree prune`. It keeps resumable and needs-attention worktrees and never touches `$TMPDIR`. A free-space reader is injected into the Runner. Before each stage, with under 5 GB free (fixed), toddler sweeps; if still under, it starts nothing new and waits like offline, checking every 5 minutes and logging `waiting: low disk (N GB free)`.

## Acceptance criteria

- [ ] Runner scenario: crash-left worktrees and branches of landed issues are gone after start-up; resumable and needs-attention ones stay
- [ ] Runner scenario: under 5 GB free, no stage starts and the run resumes when the fake reader reports space
- [ ] A low disk never ends the run or parks an issue
