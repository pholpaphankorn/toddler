---
title: Replan after findings and tracker changes
labels: [toddler]
blocked_by: [280, 267, 272]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

After a new batch of accepted findings or relevant tracker changes is read, toddler replans before selecting further work. It does not continually reorder work while an issue is running.

## Acceptance criteria

- [ ] Newly accepted findings are included in the next plan before they can be selected.
- [ ] Relevant tracker changes invalidate the saved plan.
- [ ] A running issue is not reordered or interrupted by a planning refresh.
- [ ] Planning remains bounded to one stage before the next selection batch.
