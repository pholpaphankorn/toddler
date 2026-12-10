---
title: A command that prints too much is stopped, not crashed on
labels: [parallel-safe]
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

A sandbox command (install, setup, format, verify, landing verify) is stopped once its output passes a fixed 50 MB. Today the whole output is held in memory, so a test that loops printing reaches Node's string limit within minutes, long before the 1 h command limit, and the issue parks with a bare `Invalid string length` and no log. That is what parked #162: merged with the offline handling, one test printed 260 MB in 4 minutes.

Sandcastle's `exec` collects the whole output itself, so the cap must stop the command or keep its output out of sandcastle, not trim it afterwards. Toddler keeps only the tail in memory and writes the full output, up to the cap, to the stage log. An over-cap command is handled like a timed-out one (#169): an implementation stage's format or verify goes back to the implementer with "printed over 50 MB" and the tail; an install or setup is retried; a landing verify becomes a merge fix round (trigger `verify`). Each counts toward `failedStages`.

## Acceptance criteria

- [ ] Runner scenario: a verify that prints without end is stopped at 50 MB and goes back to the implementer with "printed over 50 MB" and the output tail
- [ ] Runner scenario: the same in a landing verify becomes a merge fix round, and the next landing proceeds
- [ ] Toddler's memory stays bounded: no command's whole output is ever held as one string
- [ ] The stage log holds the output up to the cap
- [ ] An over-cap command counts one stage failure
