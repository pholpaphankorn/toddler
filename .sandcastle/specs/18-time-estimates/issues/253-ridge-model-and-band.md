---
title: Correct the similar-issue estimate with a ridge model and a band from leave-one-out errors
labels: [toddler]
blocked_by: [252]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

A ridge regression on log minutes corrects the similar-issue estimate. Its eight inputs are the similar-issue estimate in log minutes, complexity, expected lines changed in log, open questions, task type, acceptance criteria count, the parallel-safe label and the planned provider. The two are blended by their leave-one-out error. The band is the 15th to 85th percentile of leave-one-out residuals. Under 10 finished issues, the estimate borrows from pooled history of other toddler projects on this computer, weighted n divided by (n + 10), and is marked low confidence. The model is a small matrix solve with no machine-learning dependency.

## Acceptance criteria

- [ ] Each issue's estimate has a median in minutes, a band (15th to 85th percentile) and a basis.
- [ ] The regression uses exactly the eight inputs above.
- [ ] Under 10 finished issues, the pooled history is used with weight n divided by (n + 10) and the estimate is marked low confidence.
- [ ] Pooled history comes only from other toddler projects this computer runs.
- [ ] Tests use the history fixture and check the leave-one-out residuals and the band's coverage on held-out issues.
