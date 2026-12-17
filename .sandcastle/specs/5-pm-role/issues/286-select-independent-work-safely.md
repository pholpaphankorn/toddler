---
title: Identify independent work for parallel selection
labels: [toddler]
blocked_by: [280, 266]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

The planner identifies issues that can run concurrently using explicit dependency information and evidence about conflicts. It marks recommendations for parallel work without weakening declared blockers.

## Acceptance criteria

- [ ] Issues with unresolved blockers are not recommended to run concurrently with their prerequisites.
- [ ] The plan explains the basis for each parallel-safety recommendation.
- [ ] The role does not infer safety solely from different file names or paths.
- [ ] The scheduler receives the validated plan's eligible parallel work.
