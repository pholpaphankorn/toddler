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

## Format repairs (optional)

If a queued issue is malformed, you may add a top-level `repairs` list to the plan. Each entry has `issue` and either or both of:

- `addLabels`: only the toddler issue label.
- `body`: the issue's whole original body, kept verbatim, with the missing template sections or checklist added around it.

The host applies a repair only when it stays format-only and leaves the issue well-formed. Never guess what the issue should build: when the intent is missing or unclear, propose no repair; the host then asks a person in an `adult` issue and blocks the malformed one on it.
