---
title: Hold new sessions while the Mac reports memory pressure
labels: [toddler]
blocked_by: [303]
parent: 21
status: open
---

## Parent

[Multiple projects](../spec.md)

## What to build

Before a session starts, the host reads the system's memory-pressure level. While the level is at warning or critical, no new session starts. Sessions already running carry on. The first step of this issue confirms how the level is read on the target Mac, and records the command and its output in the evidence folder. Free bytes are not used, because macOS reports them without the memory it can reclaim.

## Acceptance criteria

- [ ] With a fake pressure reader at warning or critical, no session starts.
- [ ] When the level falls back to normal, a held session starts.
- [ ] Sessions already running are not stopped by a pressure change.
- [ ] The way the level is read on the Mac is recorded in the evidence folder, with its output.
- [ ] The summary records each wait for memory pressure.
