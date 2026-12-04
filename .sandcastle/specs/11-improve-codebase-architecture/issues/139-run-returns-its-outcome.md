---
title: Runner.run returns the run's outcome and the CLI prints it
labels: []
blocked_by: [135, 138]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

A run ends by handing its outcome back as data, and `toddler run` prints it. Run-level tests check the outcome instead of matching printed strings.

`Runner.run` resolves to the run's outcome: why it stopped (no available issues, no provider with quota, interrupted, interrupted while sleeping, or a host error carrying the error), how long it slept, the issues landed this run in landing order, the jobs waiting on phol, and the jobs needing attention. Runner still decides which jobs are waiting, because it asks the Forge whether it opens requests. A host error no longer rejects: once in-flight stages end, the run resolves with the error as its stop reason.

A small module holds the outcome type and one pure function that turns an outcome into today's exact summary lines and says whether the exit code is 1 (anything needing attention). The CLI prints those lines. On a host error it then prints the error on stderr and sets 1, as today. Otherwise it applies the returned exit code, so an interrupted run with an attention job still exits 1, not 130. Runner no longer sets `process.exitCode` or prints the summary.

The progress lines (sleeping until, woke, an issue paused) stay in Runner, printed while the run is going.

A run prints exactly what it printed before and exits with the same code.

## Acceptance criteria

- [ ] `Runner.run` returns the outcome and never sets `process.exitCode` or prints the end-of-run summary; a host error resolves with the error as the stop reason after in-flight stages end.
- [ ] New tests on the summary function pin every line once: each stop reason, the error message, the slept line only when the run slept and rounded to minutes, `none` for empty lists, the waiting job's branch or request URL, the attention detail with its log, and when the exit code is 1.
- [ ] The workflow tests' summary helper and their `process.exitCode` save and restore are gone; run tests assert on the returned outcome. Only the tests that count the woke and still-stopped lines keep a console capture.
- [ ] New: a host error during a run resolves with the error as the stop reason instead of rejecting.
- [ ] `toddler run`'s printed summary and exit code are unchanged, including exit 1 for an interrupted run with an attention job.
- [ ] The full test suite passes.
