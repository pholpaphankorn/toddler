---
title: Verify planning before loop selection end to end
labels: [toddler]
blocked_by: [282, 283, 284, 285, 286, 287, 288]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

A realistic end-to-end run verifies that planning uses tracker issues and estimates, obtains approval for substantive changes, applies permitted tracker writes, and hands an eligible ordered plan to the implementation loop.

## Acceptance criteria

- [ ] A run demonstrates planning before issue selection with realistic issue fixtures.
- [ ] The evidence shows an unresolved dependency held back and independent eligible work identified.
- [ ] Rejection of substantive changes leaves tracker priority and dependencies unchanged.
- [ ] A resumed run demonstrates preservation of an approved plan.
