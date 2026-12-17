---
title: Use issue estimates and blockers in planning
labels: [toddler]
blocked_by: [258, 259, 280]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

The planner reads issue estimates and the queue forecast exposed by spec 18 and uses them as evidence when ordering work. Explicit blockers always prevent an issue from being selected before its dependencies.

## Acceptance criteria

- [ ] The planner can read the stable estimate data exposed by `toddler plan --json`.
- [ ] The plan identifies estimates as estimates and includes their basis when available.
- [ ] An issue is never scheduled before an open blocker.
- [ ] Missing estimates do not prevent a valid plan.
