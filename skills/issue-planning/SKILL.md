---
name: issue-planning
description: Order a queue of issues into a plan. Use when planning which issues to build first.
---

# Issue planning

Give every queued issue exactly one plan entry: `issue`, `priority` (1 is first), `dependencies`, `parallelSafe` and a one-line `reason`. When `parallelSafe` is true, also give `parallelBasis`: the evidence the issue cannot conflict with work that may run beside it. A plan with `parallelSafe` true and no basis is rejected whole.

- Put an issue after the issues it depends on.
- Prefer issues that unblock the most others, then the smallest.
- Name only queued issues; never invent numbers.
- Keep a job already in progress ahead of new work.
- Never mark an issue with dependencies or open blockers `parallelSafe`.
