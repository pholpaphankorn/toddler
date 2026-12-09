---
title: Renew before a stage, and no refresh token in Codex sandboxes
labels: []
blocked_by: [167]
parent: 12
status: open
---
## Parent

[Overnight runs](../spec.md)

## What to build

Before handing a sandbox a login, toddler renews on the host when the token has under 2 h left (Claude `expiresAt`, Codex JWT `exp`), so stages rarely start with a token about to die. Codex sandboxes get `refresh_token: ""` so a sandbox can never break phol's own Codex login (`refresh_token_reused`), unless 166 found Codex needs it.

## Acceptance criteria

- [ ] Runner scenario: a token with under 2 h left is renewed before the stage; one with more is not
- [ ] Unit test: the Codex sandbox `auth.json` has an empty refresh token
