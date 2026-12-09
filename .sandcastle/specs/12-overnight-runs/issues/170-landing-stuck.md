---
title: `landing-stuck` after 3 h waiting online
labels: []
blocked_by: [163]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Config gains `landingTimeoutMinutes` (180). A request `waiting` past the limit, counted only while online, needs attention as `landing-stuck` with its link, so CI that never finishes or auto-merge that never fires gets phol's eye. The clock restarts on every delivery and from zero in each run, with nothing saved.

## Acceptance criteria

- [ ] Runner scenario: a request waiting 3 h online needs attention as `landing-stuck` with its link
- [ ] Runner scenario: offline time is not counted toward the limit
- [ ] Runner scenario: a merge fix delivery restarts the clock
- [ ] Config validation test for `landingTimeoutMinutes`
