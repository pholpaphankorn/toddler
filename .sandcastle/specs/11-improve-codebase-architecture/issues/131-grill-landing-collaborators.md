---
title: Grill: Landing takes narrow collaborators, not the whole Runner
labels: [adult]
blocked_by: [129]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

For a person with an agent (`/grilling`), not toddler. Settle what **Landing** is built with so that it no longer takes the whole Runner and the two stop importing each other.

Today Runner does `new Landing(this)`, and Landing uses about fifteen Runner members: state, persist, attend, git, the forge, the tracker, config, the clock, stopping, interrupted, `landedThisRun` and `stages`. Every landing test builds the full runner fixture. An issue's status changes are split across `Runner.work`, Landing and `Runner.attend`. The verify copy already went with [127](127-stage-module.md), and the Forge and Tracker changes come from [135](135-callers-ask-the-forge.md) and [136](136-tracker-module.md), so grill this after they land.

Questions to settle: what a job store looks like (persist, landed this run, attend), and whether status changes gather there. How stopping and interruption reach Landing. Which landing tests move onto real git without a Runner.

## Acceptance criteria

- [ ] The decisions are written into [the spec](../spec.md) under Implementation Decisions with the date, and Testing Decisions says which tests move to the new interface.
- [ ] The decisions are broken into toddler-ready issues in this spec (from `.sandcastle/templates/issue.md`, with numbers continuing from the highest), and the spec's candidate table links them.
- [ ] Any new domain term is added to `GLOSSARY.md`. If phol rejects the candidate for a reason a future review would need, it is recorded as an ADR in `docs/adr/` and the table says "rejected".
