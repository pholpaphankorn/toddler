---
title: What toddler cleans up after an issue, and when
labels: [wayfinder:grilling, adult]
blocked_by: [151]
assignee: phol
parent: 12
status: open
---
## Question

**Given by phol (2026-12-07):** disk space never runs out over a night; whatever toddler creates for an issue is cleaned up once it is done with that issue.

With [What a night uses up on the Mac](151-local-resources.md) in hand (a normal stage leaves nothing; the leaks are kept and crash-left worktrees with their `node_modules`, dirty verify worktrees, local `toddler/*` branches, stale `origin/toddler/*` refs, `state.json` growing with saved verify output), decide:

- For each outcome (landed, needs attention, interrupted run, crashed run), what toddler deletes and when: the stage and verify worktrees, a preserved worktree's `node_modules` vs its files, the local and remote issue branch, stale tracking refs (`git fetch --prune`?).
- Whether the next run sweeps leftovers from a dead run on start-up, and how that ties to the stale-lock check in [A run that dies or is killed](148-dead-run-leftovers.md).
- Whether `state.json` keeps verify output for landed jobs, or drops or caps it.
- Whether toddler checks free disk space (before a stage, at start) and what it does when it is low: wait, clean, or needs attention.
- Whether this repo's two sleep-based tests that flake under load (`tests/plan.test.ts:165`, `tests/workflow.test.ts:656`) get fixed as part of this spec.
- The scenario tests (A) and smoke steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).
