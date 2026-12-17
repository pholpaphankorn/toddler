---
title: Document the parent folder run and the shared limits
labels: [toddler]
blocked_by: [307, 308]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

The README and the setup output describe the parent folder run, the machine settings file and the shared limits, in the words of a person who runs toddler overnight. Setup names the machine settings file and writes its defaults, so a person can see each limit and change it in one place. The doc line for each limit says what it protects.

## Acceptance criteria

- [ ] The README describes starting every project under a parent folder with one command.
- [ ] The README lists each shared limit, its default and the file that sets it.
- [ ] Setup creates the machine settings file with its defaults when it is missing, and leaves an existing file as it is.
- [ ] A test reads the written defaults back and checks them against the config's defaults.
