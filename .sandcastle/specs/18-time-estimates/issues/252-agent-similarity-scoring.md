---
title: Score each new issue with one read-only agent call
labels: [toddler]
blocked_by: [251]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

For each new issue, one short read-only agent call on a cheap model. The agent gets the issue and the 30-issue shortlist with titles, specs, what-to-build text, criteria and changed files, and never their times. It returns the 5 most similar finished issues with a score from 0 to 10 each, a task type, a complexity from 1 to 5 anchored by the project's finished issues at each level, expected files touched, expected lines changed, the number of open questions and the risky areas touched. The agent never gives minutes. The similar-issue estimate then averages the agent's top 3 with word overlap's top 5, in log minutes.

## Acceptance criteria

- [ ] One agent call is made per new issue, and its reply is read as the rubric fields.
- [ ] The agent's input contains no finished issue's time.
- [ ] Each score is kept with its rubric version and model.
- [ ] A changed issue text or rubric version scores the issue again; an unchanged one reuses the score.
- [ ] A timed-out or malformed reply leaves the estimate to word overlap alone, and the estimate says so.
- [ ] Tests use the fake agent from the runner fixture and read back the stored scores.
