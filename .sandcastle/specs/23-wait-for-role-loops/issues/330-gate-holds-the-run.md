---
title: Keep the run online until every finding from a role session is written or dropped
labels: [toddler]
blocked_by: [264, 265, 267, 276]
parent: 23
status: closed
---

## Parent

[Wait for role loops](../spec.md)

## What to build

When a finder session ends, its findings still have to pass the host gate: the replay, the dedupe, the caps and the write. Until then the run must not treat itself as idle. A finding that is written becomes a toddler issue the run can pick up, and a finding that is dropped at any gate step stops counting. The run holds for these findings and for nothing else, so a session whose findings were all dropped lets the run go on at once.

## Acceptance criteria

- [ ] A finder session's findings keep the run online until each one is written as an issue or dropped at a gate step.
- [ ] A finding dropped at the shape check, the replay or the dedupe no longer holds the run.
- [ ] A finding that is written is visible to the next backlog check of the same run.
- [ ] A test with a fake gate that takes time to decide shows the run still online before the decision and stopped after it.
- [ ] With only the implementation loop enabled, no finding is ever waited for.
