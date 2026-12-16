---
title: Upgrade sandcastle to 0.19.0 and drop toddler's own temp-dir line
labels: [toddler]
blocked_by: [229]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

Move toddler from sandcastle 0.14.0 to 0.19.0. Sandcastle now sets the Claude temp folder itself and adds a temp-folder shim, so toddler's own line that sets it is removed. A worktree whose status check fails is kept, as toddler already does for a kept worktree. Nothing a user sees changes; this is the base the later Parent Controls issues build on.

## Acceptance criteria

- [ ] The sandcastle dependency is 0.19.0 and the lock file matches it.
- [ ] Toddler no longer sets the Claude temp-folder variable itself, and a Claude stage still runs with its temp folder set.
- [ ] The typecheck and the unit tests give the same results as on 0.14.0, apart from failures already filed for the Node version or the shell's git.
- [ ] The Seatbelt smoke test and the overnight fake-agent smoke test pass.
