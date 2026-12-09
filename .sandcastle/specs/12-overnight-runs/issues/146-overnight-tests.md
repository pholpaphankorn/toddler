---
title: How the overnight tests are built: Runner scenario tests and a fake-agent smoke run
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: open
assignee: phol
---
## Question

Settled while charting: both (A) Runner-level scenario tests in `npm test` and (C) one fake-agent smoke run of the real CLI. Decide their shape:

- **(A)**: reuse the `workflow.test.ts` fixture or a new `tests/overnight.test.ts`; how a scenario injects a failure (a fake sandcastle that misbehaves, a fake forge that fails N times); what each asserts (the run's `RunOutcome`, issues landed, nothing parked that shouldn't be).
- **(C)**: the fake agent CLI (a script standing in for `claude`/`codex` that forgets to commit, exits 1, goes quiet, prints a limit line, or does the work), the flaky fake `gh`, the throwaway repo and its issues, how it is started (`npm run smoke:overnight`?), how long it may take, and whether it runs in CI or only by hand.
- The scenario list: brainstorm it here from the failure audit; the behaviour tickets fill in what each scenario must end with.
