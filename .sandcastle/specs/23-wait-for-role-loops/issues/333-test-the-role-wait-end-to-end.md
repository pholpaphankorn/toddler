---
title: Test the role wait from an empty backlog to a built issue
labels: [toddler]
blocked_by: [332]
parent: 23
status: closed
---

## Parent

[Wait for role loops](../spec.md)

## What to build

One end-to-end test runs a fake project with an empty backlog, a fake finder that writes its issue a few fake minutes later, and a fake agent that builds the issue. It shows the run staying online through the finder's delay, building the issue it wrote and then stopping once the roles have nothing left. A second test shows that a finder writing nothing stops the run once and does not loop. Both tests use the fake clock from the runner fixture, so neither waits for real time.

## Acceptance criteria

- [ ] An end-to-end test with a fake finder that writes late shows the run online during the delay, the issue built and the run then stopped.
- [ ] A test with a finder that writes nothing shows the run stopped once with "no available issues".
- [ ] Both tests use the fake clock and the fake agent, and read the outcome, the tracker and the summary.
- [ ] Each test added here is shown to fail when the wait is removed, and passes with it.
