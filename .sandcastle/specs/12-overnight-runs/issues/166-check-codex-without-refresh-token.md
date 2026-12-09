---
title: Check Codex in a sandbox without a refresh token
labels: [adult]
blocked_by: []
parent: 12
status: open
---
## Parent

[Overnight runs](../spec.md)

## What to build

For a person, not toddler (it needs phol's real Codex login). Run Codex in a sandbox whose `auth.json` has `refresh_token: ""` and check that it works while the access token is valid, and that once it can't refresh it fails with the "access token could not be refreshed" error `loginSignal` will match. Record the result here. If it doesn't hold, 168 leaves the refresh token in place for Codex.

## Acceptance criteria

- [ ] Whether Codex runs with an empty refresh token is recorded here
- [ ] The exact failing stream line is recorded, or the outcome says Codex keeps its refresh token
