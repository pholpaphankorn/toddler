---
title: Say "needs attention", not "paused"
labels: [parallel-safe]
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

When an issue fails and is set aside, the run prints `[issue #N] paused: <detail>`. "Paused" reads as if the issue will resume during this run, but it is skipped until the next run. The glossary also lists "paused" under _Avoid_. The line says instead that the issue needs attention and gives the reason, for example `[issue #N] needs attention (stage-failed): <detail>`.

## Acceptance criteria

- [ ] The line printed when an issue is set aside says "needs attention" and names the reason
- [ ] No run output says "paused"
