---
title: Check Claude's host login renewal on the current CLI
labels: [adult]
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

For a person, not toddler (it needs phol's real Claude login). Check that host `claude auth status`, followed by a fresh Keychain read, renews an access token close to expiry on the current Claude CLI, as [What happens when a local login expires mid-run](142-login-renewal-facts.md) describes. Record the result here. If it doesn't work, the renewal step in 167 and 168 is skipped for Claude, which then relies on the retry and lift rules.

## Acceptance criteria

- [ ] The CLI version and whether the renewal produced a fresh `expiresAt` are recorded here
- [ ] Outcome noted: renewal works, or Claude skips host renewal


## Decision (2026-12-10)

Not blocking anymore. 167 checks Claude renewal itself while it runs: a renewal counts only if `expiresAt` moved later. Doing this check by hand is optional: it confirms renewal works on the current CLI.

## Closed (2026-12-10)

Not needed: closed without running the check.
