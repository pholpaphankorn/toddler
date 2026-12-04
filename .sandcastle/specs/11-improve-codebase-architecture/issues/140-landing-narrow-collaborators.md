---
title: Landing takes narrow collaborators and a shared job store, not the whole Runner
labels: []
blocked_by: [136, 139]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

Landing stops taking the whole Runner, so the two no longer import each other and Landing can be tested on real git without building a Runner.

Jobs get a module of their own: the job and state types, loading and saving state, the attention error, and a small job store that Runner and Landing share. The store holds the jobs, saves a change to a job, and remembers which issues landed this run. It holds no rules about which status follows which: implementation and review still set their statuses, Landing its landing ones, and Runner's attention handling the attention.

Runner builds Landing from its own collaborators: the job store, its git (host failures end the run) and the raw git command for the host merge (a conflict is a merge fix round, any other failure pauses the issue), the Forge, the Tracker, Stage's verify, config and the clock. Runner wraps each landing in its own attention handling, so Landing only throws. Each landing gets the run's abort signal, as a stage does, and stops waiting at once when it fires. Landing keeps printing its progress lines.

Behaviour of a run does not change.

## Acceptance criteria

- [ ] Landing does not import the runner module, and its constructor takes only the collaborators above. Runner's `new Landing(this)` is gone.
- [ ] Jobs, state loading and saving, the attention error and the job store live in their own module; Runner and Landing use the one store, and Landing never calls Runner's attention handling.
- [ ] An interrupt during a landing poll still ends the wait at once, through the signal passed to the landing.
- [ ] A new `tests/landing.test.ts` builds Landing directly on real git with a fake forge, fake tracker, fake verify and an in-memory store. It holds the landing-only tests moved from the workflow tests: chain proof, close commit then host merges, both NoneForge compare-and-swap tests, the three GitHub head tests, behind → host merge → verify → delivered, ci-failed merge fix from the pushed head, each forge attention reason, the poll interval and interrupt, a refused delivery, a long verify failure's tail, the landing half of the merge fix cap, the files tracker merge fix from the pushed close commit, a resumed job re-polling first, and the recheck landing a hand merge.
- [ ] The workflow tests keep only flows across Runner and Landing (dependents, review → PR, merge fix → delta review → landing again, rejoining at the back, a local run without autoMerge, an on-hold approved job, after a host fault), with what they assert unchanged.
- [ ] The full test suite passes.
