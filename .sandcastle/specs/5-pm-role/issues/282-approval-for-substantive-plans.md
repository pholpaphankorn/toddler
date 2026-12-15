---
title: Require approval for substantive queue changes
labels: [toddler]
blocked_by: [280]
parent: 5
status: open
---

## Parent

[Planning role](../spec.md)

## What to build

Before a changed priority or dependency can affect issue selection, toddler presents the proposed substantive changes for a person to accept or reject. Rejection or no response preserves the existing queue semantics.

## Acceptance criteria

- [ ] The proposed plan clearly distinguishes substantive changes from format-only repairs.
- [ ] Selection uses changed priorities or dependencies only after approval.
- [ ] Rejection leaves existing priority and dependency values unchanged.
- [ ] The accepted plan is recorded for run continuation.
