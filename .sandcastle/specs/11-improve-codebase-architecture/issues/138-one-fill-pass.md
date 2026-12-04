---
title: One fill pass for toddler run and toddler plan
labels: []
blocked_by: [137]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

`toddler run` and `toddler plan` make the same **fill pass**, so the plan can never explain a schedule the run won't make.

The fill pass is one decision, in its own module, given the Scheduler, the candidate issues, the jobs and the issues already in slots. It keeps today's rules: merge fixes, then waiting jobs, then fresh issues; issues that aren't ready are skipped; approved and landing jobs go to landing; a stage starts only when admitted and a provider is picked. It returns the starts (issue, role, stage label with its round, reservation), the issues going to landing, the issues that wait with a tagged reason (`no-slot`, `not-parallel-safe` with the running blockers, or `quota`), and whether anything was held by quota. It reserves as it goes, so two picks in one pass see each other, and it never awaits.

The run acts on the pass: it starts each stage and lands each landing issue, and it still reads the base and refreshes quota before the pass. Plan prints the pass, words each reason exactly as today, and releases every reservation it took. `planPass` goes.

The sleep rule is written once, as a Scheduler method that takes how much is busy and whether anything was held by quota and returns the wake plan or nothing. The run loop passes its slots plus landing jobs; plan passes its starts plus landing issues.

A run and `toddler plan` behave exactly as before.

## Acceptance criteria

- [ ] `Runner.fill` and `toddler plan` both use the fill pass; `planPass` and plan's copy of the order, readiness, admit, pick and sleep rules are gone.
- [ ] New fill pass tests on a real Scheduler with an injected usage read, asserting on the returned data: the order (replacing the workflow test "merge fixes take a free slot ahead of fresh issues"), issues not ready skipped, approved and landing jobs in landing, each tagged reason with held-by-quota, the stage label with review and merge fix rounds, and running issues counting against slots.
- [ ] The plan tests keep only wording, `--json` and that every reservation is released, and their expected text is unchanged.
- [ ] A Scheduler test shows the sleep rule gives nothing while anything is busy or nothing was held by quota, and the wake plan otherwise. The run loop's sleep tests in the workflow tests pass unchanged.
- [ ] The full test suite passes.
