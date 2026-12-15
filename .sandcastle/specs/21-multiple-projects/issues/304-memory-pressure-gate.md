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

On Linux (a server run, [spec 22](../../22-run-on-a-linux-server/spec.md)) macOS memory pressure does not exist. The same hold reads the kernel's available memory (`MemAvailable` in `/proc/meminfo`, or the container's cgroup memory limit and usage when running in a container) and holds new sessions below a floor. The first step also confirms the Linux reading and the floor on a real Linux host and records the command and output in the evidence folder. The image carries `procps` so the tools exist.

## Acceptance criteria

- [ ] With a fake pressure reader at warning or critical, no session starts.
- [ ] When the level falls back to normal, a held session starts.
- [ ] Sessions already running are not stopped by a pressure change.
- [ ] The way the level is read on the Mac is recorded in the evidence folder, with its output.
- [ ] The summary records each wait for memory pressure.
- [ ] On Linux, a fake reader below the available-memory floor holds new sessions, and one above it releases them; inside a container the cgroup limit is the ceiling.
