---
title: Show estimates and the night forecast in toddler plan and in its JSON output
labels: [toddler]
blocked_by: [254, 255, 256, 257]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

`toddler plan` gets an Estimates section, with each issue's median, 85th-percentile time, basis and the finished issues it rests on, and a Tonight section with the simulated finish times. `toddler plan --json` adds an estimates list (issue, p50 and p85 minutes, basis, neighbour numbers, scorer and rubric version) and a tonight object, in a stable shape for the planning role.

## Acceptance criteria

- [ ] `toddler plan` shows an Estimates section and a Tonight section.
- [ ] Each estimate shows its median, 85th-percentile time, basis and low-confidence mark where it applies.
- [ ] `toddler plan --json` has an estimates list and a tonight object with the fields named above.
- [ ] Adult issues show their blocking and waiting line, with no time, as issue 256 requires.
- [ ] Tests read the text and the JSON from a fixture project and compare them with the fixture's expected values.
