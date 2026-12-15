---
title: Linux CI for toddler itself
labels: [toddler]
blocked_by: []
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

When toddler lands its own changes, a GitHub Actions workflow runs on `ubuntu-24.04`: the format check, the typecheck and the tests. Ubuntu 24.04 blocks unprivileged user namespaces, which Bubblewrap needs, so the workflow has a step that allows them (the sysctl route). A small job checks that Bubblewrap can start a sandbox on the runner and records the command and its output, so [issue 321](321-bubblewrap-sandbox.md) builds on a proven runner. Tests that need Bubblewrap are marked so they skip off Linux and run here.

## Acceptance criteria

- [ ] The workflow runs on pull requests and on pushes to the default branch.
- [ ] It runs the format check, typecheck and tests on `ubuntu-24.04`, and fails when any of them fails.
- [ ] It sets the user-namespace allowance before any Bubblewrap step.
- [ ] A Bubblewrap smoke step starts a sandbox that prints its own user and a private `/tmp`, and the job log shows the output.
- [ ] The repository's existing tests that depend on macOS are skipped on Linux with a stated reason, not failing.
- [ ] The workflow holds no secret and uses no write permission beyond reading the repository.
