---
title: Share one forge request budget per GitHub account across runs
labels: [toddler]
blocked_by: [268, 300]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

Every forge call from every run charges one shared budget per GitHub account, with a REST bucket and a GraphQL bucket that match GitHub's two hourly limits. Each bucket's cap is the share set in the machine settings. A call is charged its estimated cost. When a bucket is nearly spent, a run waits for it to refill. The live remaining count from GitHub's rate-limit endpoint, read at most once per quota interval, overrides the local count when it is lower. A rate-limit reply from the forge sets a shared cooldown as well as the run's own sleep. The budget sits in front of the per-run budget from the role loops spec, which stays as it is.

## Acceptance criteria

- [ ] With a counting fake forge, two runs together never exceed one bucket's cap in an hour.
- [ ] A rate-limit reply from one run holds the other run's forge calls for the cooldown.
- [ ] A live remaining count lower than the local count holds the calls.
- [ ] REST and GraphQL calls are charged to their own buckets.
- [ ] A single run alone gets the same budget, and no run exceeds the shared cap.
