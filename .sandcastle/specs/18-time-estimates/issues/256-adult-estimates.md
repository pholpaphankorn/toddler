---
title: Estimate adult issues in person time, shown with no time until enough are recorded
labels: [toddler]
blocked_by: [193, 253]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

Adult issues are estimated as their own class, in person time, never mixed with agent minutes. The active time that issue 193 records for each closed adult issue is the history. Until about 10 adult issues have recorded times, `toddler plan` shows what each adult issue blocks and that it waits on a person, with no time.

## Acceptance criteria

- [ ] Adult estimates use only adult issues' recorded active time and never agent minutes.
- [ ] Below about 10 recorded adult issues, the adult estimate shows no time and states that it waits on a person.
- [ ] Each adult issue shows which issues it blocks.
- [ ] Tests use a fixture with adult issues below and above the threshold.
