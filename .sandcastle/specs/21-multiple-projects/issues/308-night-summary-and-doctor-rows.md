---
title: Write one night summary across runs and show it in doctor
labels: [toddler]
blocked_by: [301, 302, 303, 304, 305, 306]
parent: 21
status: closed
---

## Parent

[Multiple projects](../spec.md)

## What to build

One summary per local calendar day holds, for the whole machine and for each project, the quota reads, the forge calls charged to each bucket, the sessions started, each wait with its reason (quota back-off, forge budget, session cap, memory pressure, disk floor) and what the cleanup removed or kept. The doctor command gains rows that show the day's summary and the current shared limits.

## Acceptance criteria

- [ ] A fake run set produces a summary whose quota reads, forge calls, sessions and waits match the fake events.
- [ ] Each wait is recorded with its reason.
- [ ] The summary is kept per local calendar day, and the next day starts a new one.
- [ ] The doctor command shows the day's summary and the shared limits.
- [ ] The cleanup entries in the summary match what the cleanup removed or kept.
