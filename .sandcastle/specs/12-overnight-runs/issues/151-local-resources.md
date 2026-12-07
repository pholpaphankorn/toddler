---
title: What a night uses up on the Mac: disk space, git locks, memory and CPU
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: open
---
## Question

**Given by phol (2026-12-07):** disk space must not run out over a night. Whatever toddler creates for an issue is cleaned up once it is done with that issue.

Read the code (`src/`, and sandcastle in `node_modules/@ai-hero/sandcastle`) and find out:

- **Disk space (first priority).** Everything a stage or an issue leaves on disk: worktrees under `.sandcastle/worktrees`, each worktree's `node_modules` and build output from install, the issue branches (local and remote), sandbox homes and temp dirs, preserved worktrees after a failure, logs, `state.json`. For each: when it is created, when it is removed today (on landing, on needs attention, on a crash, never), and roughly how big it gets for this repo. What cleanup would mean "done with the issue" for each outcome (landed, needs attention, interrupted run, crashed run), and what must be kept (a preserved worktree phol needs to inspect?). What happens today when the disk fills mid-run.
- **git lock files.** All worktrees share one `.git`. Which host git commands can run at the same moment (the fill pass's `git fetch`, landing's pushes and merges, toddler's commits and resets, agents committing in their worktrees), whether toddler serializes any of them, and whether a collision ("Unable to create '….lock': File exists") is possible and what it does today (`HostError` ends the run?).
- **Memory and CPU.** What one stage costs (the agent CLI, `npm ci`, formatter, verify) and whether `maxParallelIssues: 10` can overload a laptop enough to trip timeouts or make verify flaky.

Answer with a table: resource, what uses it, when it is freed today, the risk overnight, and how a test could inject it (a full disk, a held lock).
