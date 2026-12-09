---
title: Implementer failures go back to the agent with a note
labels: []
blocked_by: [157]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

When an implementation stage leaves uncommitted files, toddler runs another implementation stage in the same worktree with a note listing the paths, so the agent commits or deletes them. "No commits", a failing formatter and a failing verify go back to the implementer with the output tail as feedback, on the same path as review findings. Each counts toward `failedStages`. Toddler never commits files an agent left behind.

## Acceptance criteria

- [ ] Runner scenarios (real Stage over a fake sandcastle): uncommitted files, no commits, formatter failing, verify failing each get another implementation stage with the expected note, then land
- [ ] The note for uncommitted files lists their paths; the others carry the output tail
- [ ] No host commit ever contains files the agent left uncommitted
- [ ] Each counts toward `failedStages`
