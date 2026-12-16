---
title: Write each estimate into the timing history when an issue is picked
labels: [toddler]
blocked_by: [254]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

When an issue is picked, its estimate (median, band, basis, scorer and rubric version) is written into the timing history as an `estimated` line. Once the issue lands, calibration can compare the estimate with the actual agent minutes. `toddler plan` reports the calibration so far.

## Acceptance criteria

- [ ] Picking an issue writes one `estimated` line with the estimate and its versions.
- [ ] Landing an issue leaves its `estimated` line in place and the actual minutes are readable beside it.
- [ ] `toddler plan` reports how many issues were estimated and how many of their actual times fell within the band.
- [ ] A failure to write the line is logged and the run carries on.
- [ ] Tests run a fake run and read the lines back.
