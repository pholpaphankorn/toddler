---
title: Check Codex in a sandbox without a refresh token
labels: [adult]
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

For a person, not toddler (it needs phol's real Codex login). Run Codex in a sandbox whose `auth.json` has `refresh_token: ""` and check that it works while the access token is valid, and that once it can't refresh it fails with the "access token could not be refreshed" error `loginSignal` will match. Record the result here. If it doesn't hold, 168 leaves the refresh token in place for Codex.

## Acceptance criteria

- [ ] Whether Codex runs with an empty refresh token is recorded here
- [ ] The exact failing stream line is recorded, or the outcome says Codex keeps its refresh token


## Decision (2026-12-10)

Not blocking anymore. 168 leaves Codex sandboxes with their refresh token, so the `refresh_token_reused` risk stays. If this check passes later, a follow-up issue blanks the refresh token in Codex sandboxes.

## Closed (2026-12-10)

Not needed: closed without running the check.
