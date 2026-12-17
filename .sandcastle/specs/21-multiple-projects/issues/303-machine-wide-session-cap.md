---
title: Cap the agent sessions running at once across every run
labels: [toddler]
blocked_by: [267, 300]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

A session is one agent stage, including finder and testing stages, or one verify run in a sandbox. The machine keeps one count of live sessions across all runs, with the cap set in the machine settings. A session starts only when both the machine slot and the run's own slot are free, and it holds the machine slot until it ends. A run that is waiting for a machine slot says so in its summary.

## Acceptance criteria

- [ ] Two fake runs that each want ten sessions, with a machine cap of ten, never run more than ten at once.
- [ ] A session ending lets the next waiting session start.
- [ ] A finder stage holds a machine slot like any other session.
- [ ] A stop releases every machine slot the run held.
- [ ] The summary records each wait for a machine slot.
