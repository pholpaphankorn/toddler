---
title: Runs that end on time with exit codes and a summary
labels: [toddler, parallel-safe]
blocked_by: [311]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

`toddler run --for <minutes>` gives a run a deadline. It starts no stage whose timeout would pass the deadline, lets running stages finish, then exits cleanly. Its exit code says what happened: all work landed, something needs attention, or the run is waiting on quota. In server mode, quota running out ends the run with the waiting-on-quota code instead of sleeping, so hosted CI minutes are not spent waiting. At the end the run writes a Markdown summary of what landed, what needs attention and why, and what it waits for, to the file `$GITHUB_STEP_SUMMARY` names when set, else to a file the run names in its output. Host mode on a laptop without `--for` behaves as before, including sleeping until quota resets.

## Acceptance criteria

- [ ] With a fake clock, a stage whose timeout does not fit before the deadline is not started, and one that fits is.
- [ ] A run at its deadline lets a running stage finish, then exits without error.
- [ ] Three different exit codes are returned for landed, needs attention and waiting on quota, each asserted from the process exit status.
- [ ] In server mode, stopped quota ends the run with the waiting-on-quota code and does not sleep; in host mode it still sleeps.
- [ ] The summary is written to `$GITHUB_STEP_SUMMARY` when set, otherwise to a named file, and lists each issue's outcome and reason.
- [ ] The summary contains no token and no agent transcript.
- [ ] A run with no `--for` and no server mode is unchanged.
