---
title: A run that dies or is killed: the lock and other leftovers
labels: [wayfinder:grilling, adult]
blocked_by: []
parent: 12
status: open
assignee: phol
---
## Question

From the [audit](141-failure-audit.md) (risk 7): `runner.lock` is removed only on a normal exit, so a crash or SIGHUP (closing the terminal) leaves it behind and the next run refuses to start. Decide how a stale lock is detected and cleared (its PID no longer alive?), how SIGHUP is treated, how unhandled rejections are handled, and what the run log (settled while charting) must record so that phol can tell in the morning why a run died. Also, whether preserved worktrees or jobs left mid-stage trip the next run. Decide the smoke-run steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).
