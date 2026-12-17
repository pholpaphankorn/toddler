---
title: Run the real app on a Mac against a seeded failing test and record the live run
labels: [adult]
blocked_by: [268, 273]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

A person runs the real toddler app on a Mac against a scratch repository whose test is seeded to fail. The run uses the testing loop and the implement-review loop together, with real git and the real sandboxes, and a fake agent for the model calls. The run files the testing finding as an issue, the implement-review loop picks it up, and the run's logs and the issue are kept as evidence. This is the live test of the testing role, and it stays with a person because a toddler session cannot start a run from inside its own sandbox.

## Acceptance criteria

- [x] `toddler` on the scratch repository files one testing issue for the seeded failure.
- [x] The implement-review loop picks up that issue in the same run.
- [x] The run's logs and the written issue are saved in the evidence folder.
- [x] A second run on the same repository files no duplicate issue.
- [x] The run is recorded with its commit, its Node and git versions and its result.
