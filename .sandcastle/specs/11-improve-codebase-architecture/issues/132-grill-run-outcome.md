---
title: Grill: Runner.run returns the run's outcome and the CLI prints it
labels: [adult]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

For a person with an agent (`/grilling`), not toddler. Settle whether `Runner.run` should return the run's outcome (what landed, what waits on phol, what needs attention, how long it slept) and leave printing and the exit code to the CLI. Marked speculative in the review: rejecting it is a fine outcome.

Today `Runner.run` prints the end-of-run summary and sets `process.exitCode`, so run-level tests in `workflow.test.ts` replace `console.log` and `process.exitCode` and match strings. Runner also prints while it sleeps and wakes.

Questions to settle: the outcome's shape. Whether the sleep and wake lines move too, or stay as progress output. Which workflow tests switch to asserting on the outcome.

## Acceptance criteria

- [ ] The decisions are written into [the spec](../spec.md) under Implementation Decisions with the date, and Testing Decisions says which tests move to the new interface.
- [ ] The decisions are broken into toddler-ready issues in this spec (from `.sandcastle/templates/issue.md`, with numbers continuing from the highest), and the spec's candidate table links them.
- [ ] Any new domain term is added to `GLOSSARY.md`. If phol rejects the candidate for a reason a future review would need, it is recorded as an ADR in `docs/adr/` and the table says "rejected".
