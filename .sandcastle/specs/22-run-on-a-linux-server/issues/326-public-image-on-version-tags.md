---
title: Publish the image to GitHub Container Registry on version tags
labels: [toddler, parallel-safe]
blocked_by: [325]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

A release workflow builds the image from [issue 325](325-dockerfile.md) and pushes it to GitHub Container Registry as a public image each time a version tag is pushed, so CI pulls it in seconds instead of building it every run. The image is tagged with the version and with `latest` for the newest release. The workflow uses the repository's own token to push and holds no other secret. This is a public artifact; the first push needs the package set public by a person, which the issue notes in its evidence.

## Acceptance criteria

- [ ] Pushing a version tag runs the workflow, which builds and pushes the image with the version tag and `latest`.
- [ ] The workflow does not run on branches or pull requests from forks.
- [ ] Only the repository's token is used, with permission to write packages and nothing broader.
- [ ] The pushed image passes the same doctor and Bubblewrap smoke as [issue 325](325-dockerfile.md), run against the published tag in the workflow.
- [ ] The image contains no secret (checked with the image history).
