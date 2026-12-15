---
title: Hold new stages while the project's disk is below its floor
labels: [toddler, parallel-safe]
blocked_by: [300]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

Before a stage creates its worktree, the host reads the free space on the volume that holds the project. Below the floor set in the machine settings, no new stage starts. The run waits, shows "disk low" in its summary and starts again when space returns. Stages already running finish. The gate runs after the night cleanup has had its chance to free space.

## Acceptance criteria

- [ ] With a fake free-space reader below the floor, no stage creates a worktree.
- [ ] The run's summary says "disk low" while it waits.
- [ ] The stage starts when the fake reader reports space above the floor.
- [ ] Stages already running finish and are not stopped by the gate.
- [ ] The night cleanup runs before the gate decides.
