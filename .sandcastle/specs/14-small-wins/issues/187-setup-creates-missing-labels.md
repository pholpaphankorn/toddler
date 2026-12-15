---
title: toddler setup creates missing labels on GitHub and GitLab
labels: [toddler, parallel-safe]
blocked_by: []
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build

On a GitHub or GitLab repository, `toddler setup` creates each toddler label that is missing: the issue label, the parallel label, the adult label and each blocked label. Labels that already exist are left as they are. A label that cannot be created is named in setup's output, and setup goes on to finish. `toddler doctor` still reports anything missing.

## Acceptance criteria

- [ ] On a GitHub repository with none of the labels, `toddler setup` creates `toddler`, `parallel-safe`, `adult`, `blocked` and `on-hold`.
- [ ] On a GitLab repository with some of the labels, setup creates only the missing ones.
- [ ] A label that already exists keeps its colour and description.
- [ ] Running setup a second time creates nothing.
- [ ] A label that fails to create is named in setup's output, and setup still writes the planning kit and runs doctor.
- [ ] On a files tracker or `forge: "none"`, setup creates no labels.
- [ ] Tests cover the missing-only, second-run and failed-create cases on the forge test doubles.
