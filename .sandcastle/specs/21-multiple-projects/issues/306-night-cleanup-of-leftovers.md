---
title: Remove leftovers older than a week that no live run holds
labels: [toddler, parallel-safe]
blocked_by: [300]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

Leftovers older than seven days are removed when no live run holds them: preserved worktrees, sandbox roots left by a crash, host temp worktrees left by a crash, and dirty verify worktrees with their branches. A preserved worktree with uncommitted edits is never removed. It is listed in the night summary for a person to decide. Each removal is written to the night summary.

## Acceptance criteria

- [ ] A clean leftover eight days old is removed, and a clean one six days old is kept.
- [ ] A leftover eight days old that a live run holds is kept.
- [ ] A preserved worktree with uncommitted edits is kept, and it is listed in the summary.
- [ ] Each removal is written to the summary.
