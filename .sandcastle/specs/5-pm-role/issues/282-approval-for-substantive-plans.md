---
title: Require approval for substantive queue changes
labels: [toddler]
blocked_by: [280]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

Before a changed priority or dependency can affect issue selection, toddler writes one `adult` issue per proposed plan. It lists the substantive changes for a person to accept or reject, apart from format-only repairs. Rejection or no response preserves the existing queue semantics.

## Acceptance criteria

- [ ] Each proposed plan is one `adult` issue that clearly distinguishes substantive changes from format-only repairs.
- [ ] Selection uses changed priorities or dependencies only after approval.
- [ ] Rejection leaves existing priority and dependency values unchanged.
- [ ] The accepted plan is recorded for run continuation.
