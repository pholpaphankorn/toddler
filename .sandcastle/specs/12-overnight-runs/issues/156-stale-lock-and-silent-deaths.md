---
title: A dead run never blocks the next, and a silent death is reported
labels: []
blocked_by: [155]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

`runner.lock` holds the PID and the process start time. At start, a live PID with the same start time still refuses the run, as today. A dead PID, or one reused by another process, is cleared with the log line `cleared stale lock left by run <pid>`. There is no `--force`. Alongside the stale-lock check, the previous run log is checked for its final line; if it has none, toddler logs and prints `previous run <pid> ended without a final line …; last line: …`. PID liveness is injected into the Runner like clock, git and gh.

## Acceptance criteria

- [ ] Unit tests for the lock check: live same start time refuses; dead PID clears; reused PID (different start time) clears
- [ ] A cleared lock logs `cleared stale lock left by run <pid>`
- [ ] A previous log with no `run ended:` line is reported with its last line, in the log and on the terminal
- [ ] A previous log that ended normally is not reported
