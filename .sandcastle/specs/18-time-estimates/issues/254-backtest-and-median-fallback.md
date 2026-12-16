---
title: Check each run against a backtest and fall back to the median when no model beats it
labels: [toddler, parallel-safe]
blocked_by: [253]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

On every run, a walk-forward backtest over the finished issues reports how often an estimate falls within twice the actual time, how often the band covers the actual time, and Standardised Accuracy against random guessing. If no model beats the median of past issues, the estimate shows that median and says so. The scorer sits behind one interface, so another scorer can run the same backtest. The captain chose to compare Jev against the agent scorer on the same 63-issue history; that comparison runs once an OpenRouter key under $1 is given.

## Acceptance criteria

- [ ] Each run reports the within-2x share, the band coverage and Standardised Accuracy.
- [ ] When no model beats the median, the estimate is the median and the output says so.
- [ ] The scorer is one interface, and a second scorer runs the same backtest unchanged.
- [ ] With an OpenRouter key, the same backtest runs with Jev as the scorer, and both results are recorded in the evidence folder.
- [ ] Tests on the history fixture check the median fallback is chosen when the model is worse.
