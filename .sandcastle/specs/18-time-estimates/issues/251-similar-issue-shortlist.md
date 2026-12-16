---
title: Find similar finished issues by word overlap and give a similar-issue estimate
labels: [toddler]
blocked_by: [250]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

For a new issue, pick the 30 finished issues whose text is most alike by word overlap, computed without a library. From those, the similar-issue estimate averages the log minutes of the 5 closest by word overlap. The agent scoring in the next issue adds its own top 3. This issue ships the word-overlap side alone, so a person can read a similar-issue estimate before any agent is involved.

## Acceptance criteria

- [ ] For a new issue, the shortlist holds 30 finished issues, or every finished issue when fewer exist.
- [ ] The word-overlap estimate averages the log minutes of the 5 closest shortlisted issues.
- [ ] An issue with no finished issue above zero overlap gets no similar-issue estimate.
- [ ] Each estimate lists the issues it is based on.
- [ ] Tests run against a fixed history fixture and read the estimate and the neighbour list back.
