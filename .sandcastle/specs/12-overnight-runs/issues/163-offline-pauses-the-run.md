---
title: Offline pauses the run instead of ending it
labels: []
blocked_by: [157, 161]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

A reachability probe is injected into the Runner: one no-auth HTTPS request to the forge's host, where any HTTP response means online (forge `none` has nothing to probe). After any failed network git or `gh`/`glab` call, the probe runs. Offline: no stage starts and landing pauses, while running stages finish or fail; the probe repeats every 5 minutes on the clock with no limit. A stage that fails while offline doesn't count toward `failedStages` and re-runs as it was once back online. The run log notes going offline (with the error), every hour still offline, and coming back. `RunOutcome` gains total time offline and the CLI prints it.

## Acceptance criteria

- [ ] Runner scenario: a fetch fails as offline; no stage starts, the probe repeats every 5 min on the fake clock, and the run carries on and lands everything when back
- [ ] Runner scenario: a stage failing while offline leaves `failedStages` unchanged and re-runs
- [ ] Runner scenario: a forge call failing while the probe answers is not treated as offline
- [ ] The log has the offline, hourly and back lines; the outcome shows offline time
