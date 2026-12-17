---
title: Start one independent run for each project under a parent folder
labels: [toddler]
blocked_by: [301, 302, 303, 305]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

`toddler` run in a folder that is not itself an initialised project starts one run for each direct child folder that is an initialised project. Each project run is a separate process with its own log, lock, state, slots and loops. A run in a folder that is itself a project runs only that project. `toddler run --loop <name>` passes its selection to every project run. The parent waits for every project run, prints one line per project with its outcome, and a stop from the parent stops every project run. The shared limits from earlier issues apply to all of them.

## Acceptance criteria

- [ ] A parent with two initialised children and one plain folder starts the two children and not the plain folder.
- [ ] A project whose lock is held is reported as refused, and the others still run.
- [ ] A child that fails does not stop the other children.
- [ ] `--loop` from the parent applies to every child run.
- [ ] A stop from the parent stops every child run and releases their machine slots.
- [ ] A run inside a project folder runs that project alone.
