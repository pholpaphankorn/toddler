---
title: Grill: one fill pass for toddler run and toddler plan
labels: [adult]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

For a person with an agent (`/grilling`), not toddler. Settle one fill-pass decision that `toddler run` acts on and `toddler plan` prints, so that the plan can't drift from the run.

Today `planPass` copies `Runner.fill`'s order (merge fixes, then waiting jobs, then fresh issues), readiness, landing hand-off, admit-then-pick and sleep rules by hand, and adds its own "why" text. `planPass` and `Scheduler.wakePlan` both read Quotas' `values`, `disabled`, `disabledModels`, `unverified` and `permanent` maps directly.

Questions to settle: what the decision returns (what to start, what goes to landing, why the rest wait, whether to sleep). Where it lives (Scheduler or its own module). What a provider-availability interface looks like so that Quotas' maps go private. How plan keeps releasing every reservation it takes. Which plan and scheduler tests become tests of the shared decision.

Out of scope: the slot and quota rules themselves ([spec 9](../../9-scheduling-and-quota/spec.md)).

## Acceptance criteria

- [ ] The decisions are written into [the spec](../spec.md) under Implementation Decisions with the date, and Testing Decisions says which tests move to the new interface.
- [ ] The decisions are broken into toddler-ready issues in this spec (from `.sandcastle/templates/issue.md`, with numbers continuing from the highest), and the spec's candidate table links them.
- [ ] Any new domain term is added to `GLOSSARY.md`. If phol rejects the candidate for a reason a future review would need, it is recorded as an ADR in `docs/adr/` and the table says "rejected".
