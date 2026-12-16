---
title: Drop a finding whose repro does not fail twice on the base branch
labels: [toddler, parallel-safe]
blocked_by: [262]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

A finding with a repro command is replayed by the host before it is written. The host runs the command twice on the base branch, in a sandbox with no agent. A finding is kept only when both runs fail. A run that passes on either replay is dropped as flaky. A finding with no repro command is not replayed and is dropped with a count, because a bug report without a repro cannot prove its own failure.

## Acceptance criteria

- [ ] A repro that fails on both replays is kept.
- [ ] A repro that passes on one replay is dropped as flaky and writes nothing.
- [ ] A finding with no repro command is dropped and counted.
- [ ] The replay runs with no agent session in its sandbox.
- [ ] The tests run the replay against a fixture repository with one failing and one passing command, and read the outcomes back.
