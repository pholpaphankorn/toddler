---
title: A run that dies or is killed: the lock and other leftovers
labels: [wayfinder:grilling, adult]
blocked_by: []
parent: 12
status: closed
assignee: phol
---
## Question

From the [audit](141-failure-audit.md) (risk 7): `runner.lock` is removed only on a normal exit, so a crash or SIGHUP (closing the terminal) leaves it behind and the next run refuses to start. Decide how a stale lock is detected and cleared (its PID no longer alive?), how SIGHUP is treated, how unhandled rejections are handled, and what the run log (settled while charting) must record so that phol can tell in the morning why a run died. Also, whether preserved worktrees or jobs left mid-stage trip the next run. Decide the smoke-run steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).

## Answer

Grilled with phol, 2026-12-09. Today the lock survives only a death with no handler: SIGHUP (no listener, so Node's default kills at once), SIGKILL, power loss or Node aborting. `process.on("exit")` and the `finally` already cover a normal end, `process.exit` and an uncaught throw.

- **Stale lock.** `runner.lock` holds the PID and the run's start time. At start, a lock whose PID is alive and started at that time (`ps -o lstart= -p <pid>`) is a live run: refuse, as today. A dead or reused PID is stale: remove it, log `cleared stale lock left by run <pid>`, and start. No `--force`.
- **SIGHUP** (terminal closed) is a clean stop like the first Ctrl+C: state left to resume, lock removed, log `stopped: terminal closed`. A run meant to outlive its terminal is started under `nohup` or tmux; the spec's docs say so.
- **`uncaughtException` / `unhandledRejection`** handlers write the full stack to the run log and stderr, mark the run `crashed: toddler bug`, remove the lock and exit 1. No attempt to carry on: each one is a bug for a fix issue.
- **The run log** (`.sandcastle/logs/`, settled while charting) is written synchronously (`appendFileSync`) so a crash loses no lines: a start line (toddler version, PID, providers, base branch), every stop with its reason (stack for host errors and crashes), any signal received, the end-of-run summary, and a final `run ended: <reason>`. A death nothing can catch is told by the next run: a previous log with no `run ended` line is logged and printed as `previous run <pid> ended without a final line (killed, power loss or out of memory); last line: …`. This check goes with the stale-lock check.
- **Jobs left mid-stage** resume at their saved status; the interrupted stage costs nothing (no stage failure, no review round). A crash-left worktree is reused by that issue's next stage, as today. Deleting leftovers and sweeping at start-up is [What toddler cleans up after an issue](152-cleanup-after-issues.md)'s, which can use the stale-lock check as its signal that the previous run is dead.
- **Half-done host git** in an issue's worktree (a merge, rebase or cherry-pick the host started, e.g. a merge fix round's `git merge --no-commit`): before the resumed step runs again, the host aborts it and the step redoes it from scratch. Uncommitted agent files are left and go back to the agent ([143](143-agent-fixable-failures.md)). Never a `HostError` that ends the run.

**Scenario and unit tests (A)**: the stale-lock check (dead PID, reused PID, live run); the previous-log check; a resumed job whose interrupted stage costs nothing; a resumed merge fix with a merge left in progress. **Smoke steps (C)**: `kill -9` the run mid-stage, run again: it clears the stale lock, reports the previous run ended without a final line, resumes the issue and finishes the backlog; `kill -HUP` a run: it stops cleanly, the lock is gone, the log says `terminal closed`.
