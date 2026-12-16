---
title: Run a finder stage that reads the base branch and ends in findings
labels: [toddler]
blocked_by: [266, 262]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

A finder stage is the shared shape the testing role and the later finder roles use. It gets a fresh worktree on the landed base branch. It runs one charter session of up to 90 minutes inside the sandbox, with no forge token. It commits nothing and ends with one findings block, checked by the shape check and then the host gate. It takes a slot only when no toddler issue is ready to start and nothing waits to land. Only one finder stage runs at a time, and it runs only on spare quota, using the review role's models.

## Acceptance criteria

- [ ] A finder stage gets a worktree on the landed base branch, not an issue branch.
- [ ] A finder session that edits files and tries to commit leaves the base branch unchanged.
- [ ] A finder stage starts only when no toddler issue is ready and nothing waits to land.
- [ ] A second finder stage waits while one is running.
- [ ] A finder stage's findings block reaches the host, which runs the shape check on it.
- [ ] Tests use the fake agent from the runner fixture and read back the base branch and the findings.
