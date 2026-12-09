---
title: Shared Runner fixture and steady tests
labels: []
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Prefactor for every overnight issue. Move `fixture`, `realStage`, `scripted` and the fakes out of the workflow tests into one shared runner fixture, and add an empty overnight test file that uses it. A new scenario should take a few lines on the same fakes: the real Stage over a fake sandcastle, scripted outside calls, and the fake clock. Also move the two sleep-based tests that flake under load (the workflow and agent-stop tests that wait on real timers) to the fake clock or an awaited event. No behaviour changes.

## Acceptance criteria

- [ ] The workflow tests use the shared runner fixture and still pass unchanged in what they check
- [ ] An overnight test file exists and runs one trivial scenario through the shared fixture
- [ ] No test waits on a real timer to let work happen; the former flaky tests use the fake clock or an awaited event
- [ ] `npm test` and `npm run typecheck` pass
