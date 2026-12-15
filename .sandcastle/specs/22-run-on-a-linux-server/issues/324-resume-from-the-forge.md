---
title: Resume from the forge on a fresh checkout
labels: [toddler, parallel-safe]
blocked_by: []
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

An ephemeral runner starts with no saved state and no local branches. When a run starts with no state, it rebuilds from the forge: each open `toddler/issue-N` pull or merge request is adopted as a landing job and carries on landing (waiting for checks, merging, or reporting what blocks it), and a toddler branch on the forge with no request is deleted, never forced and never touching a branch a person owns. An issue whose stage was cut off by a job limit has no request and is started again from the beginning. The run's summary says what it adopted, deleted and restarted.

## Acceptance criteria

- [ ] With a fake forge holding one open toddler request and an empty state, the run adopts it and lands it without redoing its stage.
- [ ] A toddler branch with no request is deleted with a normal delete, and a branch not named like a toddler branch is left alone.
- [ ] An issue with no request and no state is started again, not skipped.
- [ ] No resume step uses a force push.
- [ ] With existing state, behaviour is unchanged.
- [ ] The summary lists adopted, deleted and restarted items.
