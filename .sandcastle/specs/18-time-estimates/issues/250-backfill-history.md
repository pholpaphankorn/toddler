---
title: Backfill the timing history from old stage logs and git
labels: [toddler]
blocked_by: [229, 191, 193]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

Before the timing history has records of its own, read toddler's old stage logs and git history once and write them into the history as backfilled records. Each stage's start comes from its log's name, its end from the file's modified time, and its provider and role from the name. Each landed issue gets its landing commit's size and its issue text at the time. Backfilled records carry the same schema as recorded ones and are marked as backfilled.

## Acceptance criteria

- [ ] Running the backfill on toddler's own repository writes records for 63 issues and 324 stages.
- [ ] Each backfilled stage has its role, provider, model, start and end.
- [ ] Each backfilled landed issue has its files changed, lines added and lines removed.
- [ ] Each backfilled record is marked as backfilled.
- [ ] Running the backfill twice writes no duplicate records.
- [ ] Tests read the backfilled lines back from a fixture copy of old logs and a fixture git history.
