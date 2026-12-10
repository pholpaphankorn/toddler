---
title: Renew before a stage
labels: []
blocked_by: [167]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Before handing a sandbox a login, toddler renews on the host when the token has under 2 h left (Claude `expiresAt`, Codex JWT `exp`), so stages rarely start with a token about to die. If a Claude renewal leaves `expiresAt` unchanged, the stage starts with the current token. Codex sandboxes keep their refresh token for now: blanking it waits on the by-hand check in 166.

## Acceptance criteria

- [ ] Runner scenario: a token with under 2 h left is renewed before the stage; one with more is not
- [ ] Runner scenario: a Claude renewal that leaves `expiresAt` unchanged still starts the stage
