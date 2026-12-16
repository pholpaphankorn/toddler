---
title: Run every enabled loop in one run, and let a flag pick some
labels: [toddler]
blocked_by: [229]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

A run holds a set of loops. `toddler` with no flag runs every loop the config enables, and the implement-review loop is enabled by default, so existing runs behave as before. `toddler run --loop <name>` runs only the named loops, and the flag can repeat. A loop takes its slots, quota and budget from the run, so two loops never run as two runs. An unknown name is refused, and the message lists the valid names.

## Acceptance criteria

- [ ] `toddler` with no flag runs every loop the config enables.
- [ ] `toddler run --loop implement-review` runs that loop alone and no other.
- [ ] Repeating the flag runs each named loop.
- [ ] An unknown loop name is refused, and the message lists the valid names.
- [ ] With the config enabling only the implement-review loop, a run behaves as it did before this change.
- [ ] Tests run a fake run with each selection and read back which loops started.
