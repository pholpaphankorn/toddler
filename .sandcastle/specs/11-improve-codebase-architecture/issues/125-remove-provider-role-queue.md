---
title: Let same-provider, same-role stages run at the same time
labels: [parallel-safe]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

When two issues are both in the same role with the same provider (for example, both implementing on Codex), their stages run at the same time instead of taking turns. Only free slots and quota reservations limit how many stages run. The `provider-role` queue in front of every stage goes away, and nothing replaces it.

## Acceptance criteria

- [ ] Two stages with the same provider and the same role, for different issues, run at the same time.
- [ ] The test asserting that same provider/role stages queue is replaced by one asserting they overlap.
- [ ] Nothing else limits stage concurrency apart from slots and quota reservations.
