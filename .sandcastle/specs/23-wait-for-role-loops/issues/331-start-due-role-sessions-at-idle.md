---
title: Start a due role session before an idle run stops
labels: [toddler]
blocked_by: [266, 267, 272, 330]
parent: 23
status: closed
---

## Parent

[Wait for role loops](../spec.md)

## What to build

When no toddler issue is ready and nothing is running, an idle run checks each enabled role loop's cadence. A role whose session is due starts a finder stage in the run, under spec 19's rule that a finder takes a slot only when no issue is ready. The testing role's session is due when a spec's last issue has landed since its last session, or on its nightly baseline. A run that lands the last issue of a spec therefore runs that spec's testing session before it stops. The refactoring and security roles join this check when their own issues land.

## Acceptance criteria

- [ ] When the backlog is empty and the testing cadence is due, the run starts a testing session before it stops.
- [ ] A role whose cadence is not due does not start, and the run does not wait for it.
- [ ] A finder stage still takes a slot only when no toddler issue is ready to start and nothing is waiting to land.
- [ ] A test with a fake run and a fake clock shows the due session starting at idle and no session starting when nothing is due.
