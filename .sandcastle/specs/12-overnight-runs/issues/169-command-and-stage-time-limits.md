---
title: Command and stage time limits; interrupt kills sandbox commands
labels: []
blocked_by: [157]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Config gains `commandTimeoutMinutes` (60) and `stageTimeoutMinutes` (180). Toddler enforces its own timeout and abort on sandbox commands, since sandcastle's `exec` takes neither. A timed-out format or verify goes back to the implementer with "ran past 1 h"; a timed-out install or setup is retried; a timed-out landing verify becomes a merge fix round (trigger `verify`), so the landing queue behind it moves. Each counts toward `failedStages`. A stage past its limit is stopped and counts as one stage failure, with a note to finish in smaller steps; sandcastle's 600 s idle timeout stays. An interrupt closes running sandboxes, killing their commands, so Ctrl+C ends the run at once.

## Acceptance criteria

- [ ] Runner scenario: a hung verify is killed at 1 h on the fake clock and goes back with "ran past 1 h"
- [ ] Runner scenario: a hung landing verify becomes a merge fix round and the next landing proceeds
- [ ] Runner scenario: a stage past 3 h is stopped, counts one failure and re-runs with the smaller-steps note
- [ ] Runner scenario: an interrupt during a hung command ends the run promptly
- [ ] Config validation tests for the two new limits
