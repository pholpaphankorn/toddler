---
title: Keep machine-wide shared state under one lock and one settings file
labels: [toddler]
blocked_by: []
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

One per-user folder outside every project holds the state that all runs share. Every reader and writer takes one machine-wide lock. The lock records the holder's process ID and start time, so a lock left by a dead process is cleared, and a lock held by a live process with the same start time is respected, as spec 12 already does for a project's lock. Each file is written whole and renamed into place. A machine-level settings file holds the shared limits. A project's config refuses a shared limit with a message that names the settings file.

## Acceptance criteria

- [ ] Two runs in one test process, each with its own project, read and write the shared folder through the same lock and never both hold it.
- [ ] A lock left by a process that has died is cleared, and a lock held by a live process with the same start time is respected.
- [ ] A shared limit set in a project's config is refused, and the message names the machine settings file.
- [ ] The machine settings file's defaults are read when it is absent, and a missing file creates no error.
- [ ] A write that stops part way leaves the previous file intact.
