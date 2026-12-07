---
title: Check that concurrent Codex sandboxes keep their login
labels: [adult]
blocked_by: [125]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

For a person, not toddler (it needs phol's real Codex login). Once 125 lands, run toddler with several issues implementing on Codex at the same time. Keep it running across an access-token refresh (Codex refreshes when the token is within 5 minutes of `exp`; see [codex-login-facts](../../../../docs/research/codex-login-facts.md)). Then watch for `refresh_token_reused` in the stage logs and in the host's own Codex login.

## Acceptance criteria

- [ ] A run with several concurrent Codex stages in the same role is recorded, with the token's `exp` and whether a refresh happened during the run.
- [ ] Outcome noted here: no failures, or a failure that brings [spec 6 Provider logins](../../6-provider-logins/spec.md) back.

## Answer

Closed without a dedicated run (phol, 2026-12-07). The refresh only happens near the access token's `exp` (host token at the time: 2026-12-14 15:53, about 10 days per token), so a targeted test means waiting for that moment. Instead, normal long-running use will show it: if a Codex stage ever fails with `refresh_token_reused` or "could not be refreshed", that is the failure this issue looked for, and it brings [spec 6 Provider logins](../../6-provider-logins/spec.md) back.
