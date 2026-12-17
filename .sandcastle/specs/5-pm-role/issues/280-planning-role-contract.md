---
title: Define the planning role contract and output
labels: [toddler]
blocked_by: [266, 268]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

The host has a bounded planning stage that receives the current queue, shared run resources and configured role settings, then returns a validated structured plan before loop selection. The planning role has no direct tracker credentials or write path.

## Acceptance criteria

- [ ] The default run invokes planning before selecting work.
- [ ] The plan identifies ordered issues, priorities, dependencies, parallel-safety recommendations and reasons.
- [ ] Planner input contains no forge credentials and planner output cannot write directly to a tracker.
- [ ] Invalid output produces no partial plan application.
