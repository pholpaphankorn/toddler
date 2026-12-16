---
title: Simulate tonight's queue 1,000 times to give a finish time at the median and the 85th percentile
labels: [toddler, parallel-safe]
blocked_by: [253]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

Each run simulates 1,000 nights. In each, every issue's minutes are drawn from a log-normal distribution at its estimate, and the queue is played through the fill rules: slots, blockers and parallel-safe. The result is the time by which the queue finishes at the median and at the 85th percentile, in the project's local time. Quota sleeps are not modelled here.

## Acceptance criteria

- [ ] The simulation uses the fill rules that `toddler plan` uses, not a copy of them.
- [ ] With a fixed seed, the p50 and p85 finish times are the same on every run.
- [ ] A blocker or parallel-safe change moves the result in the expected direction.
- [ ] The finish times are written in the project's local time.
- [ ] Tests use a fixed seed and a small queue fixture.
