---
title: Read Claude quota from stage streams
labels: [toddler, parallel-safe]
blocked_by: []
parent: 6
status: closed
---

## Parent

[Provider logins](../spec.md)

## What to build

A setup token has no `user:profile` scope, so the usage endpoint refuses it. In that case toddler reads Claude's quota from the `rate_limit_event` lines in Claude Code's stream output, which carry `utilization`, `resetsAt` and `rateLimitType` (present in Claude Code 2.1.336, undocumented). The reading is recorded after each Claude stage and feeds the same thresholds and reset times the usage endpoint feeds today. Before a run's first Claude stage the quota is unknown, and toddler runs it anyway.

The event is undocumented, so a Claude Code update could rename it. When a Claude stage ends with no readable event, quota stays unknown, the run goes on quota-blind for Claude, and doctor shows a warning naming the Claude Code version. A login that can read the usage endpoint keeps using it.

## Acceptance criteria

- [ ] Fixtures taken from a real Claude Code stream, saved in the repository, yield the expected utilization, reset time and limit type.
- [ ] A reading from the stream moves Claude to the same quota state (running, near limit, stopped until reset) as an equal endpoint reading.
- [ ] With no reading yet, a Claude stage still starts.
- [ ] With a stream that holds no `rate_limit_event`, quota stays unknown, the run carries on and doctor warns with the Claude Code version.
- [ ] A malformed event line is ignored without stopping the stage.
- [ ] A login that can read the usage endpoint still uses it, covered by the existing quota tests.
