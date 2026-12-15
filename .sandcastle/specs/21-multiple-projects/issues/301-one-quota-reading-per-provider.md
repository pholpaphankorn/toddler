---
title: Share one quota reading per provider across every run
labels: [toddler, parallel-safe]
blocked_by: [300]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

The quota reader moves from each run's own throttle to the machine's shared state. A reading is reused for the quota read interval, so at most one network read per provider per interval happens across all runs. An HTTP 429 or 403 from a usage endpoint sets one shared back-off for that provider: the `Retry-After` when sent, else five minutes, capped at one hour. While a back-off is set, no run starts a stage that needs that provider. Sessions already running carry on.

## Acceptance criteria

- [ ] Two runs that read in the same interval cause one network read, with a counting fake provider.
- [ ] A 429 from the fake provider holds both runs' stage starts until its back-off ends.
- [ ] A `Retry-After` value sets the back-off. Without one the back-off is five minutes, and a value over one hour is capped at one hour.
- [ ] A session already running is not stopped by a back-off.
- [ ] The run's summary says which provider it waits for.
