---
title: Stage failure budget: failedStages and plain re-runs
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

The job gains `failedStages`; config gains `maxFailedStages` (default 6, validated). Every stage-failure kind adds to it, across both roles. A passing stage resets it, and so does a later run retrying the issue. It never touches `reviewRounds`. At the cap the issue needs attention as `stage-failed`, with the last failure as its detail; below the cap it no longer parks. In this issue the plain kinds re-run the same stage as it was with no note, and the scheduler may pick the other provider: a failed sandbox install or setup, sandcastle's idle timeout, and an agent error that isn't a limit. Later issues route the other kinds through this budget.

## Acceptance criteria

- [ ] Runner scenario, table-driven over install failure, setup failure, idle timeout and non-limit agent error: each re-runs the stage and the issue lands
- [ ] Runner scenario: 6 failures in a row needs attention as `stage-failed` with the last failure as detail
- [ ] Runner scenario: 5 failures, a pass, then 5 more does not need attention
- [ ] A stage failure never changes `reviewRounds`; a new run resets `failedStages`
- [ ] Config validation test for `maxFailedStages`
