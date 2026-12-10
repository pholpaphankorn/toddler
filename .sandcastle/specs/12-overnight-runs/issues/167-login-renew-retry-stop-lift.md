---
title: Login failures renew, retry, stop and lift
labels: []
blocked_by: [157]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Each provider adapter gains `loginSignal(line)` beside `limitSignal`, matching Claude's `authentication_failed` / `api_error_status: 401` lines and Codex's "access token could not be refreshed" error. Adapters gain a host login check and a host renewal (Claude: host `claude auth status`, then a fresh Keychain read; Codex: app-server `account/read {"refreshToken":true}`), injected so tests can fake them. A Claude renewal counts only if the Keychain `expiresAt` is later than before; if it isn't, the renewal failed and the rules below apply (no by-hand check of this first; 165 stays open as an optional one). A stage failing on login gets one renewal and one retry, and costs nothing. A failed renewal, or a second login failure, stops that provider and puts the job back to ready, so the other provider takes over. A login stop lifts on the quota-read timer once a fresh host login check passes. A provider with no login at startup is stopped and lifted the same way, replacing today's permanent lock-out. With every provider login-stopped or quota-unverified, the run sleeps with no limit. The log says `[login] <provider> renewed` and `[login] <provider> stopped: login expired; run <sign-in command>`; `RunOutcome` lists providers still login-stopped with their sign-in command.

## Acceptance criteria

- [ ] Unit tests: each adapter's `loginSignal` against the stream lines from the research
- [ ] Runner scenario: a login failure, one renewal and a passing retry; `failedStages` unchanged
- [ ] Unit test: a Claude renewal whose `expiresAt` did not move counts as failed
- [ ] Runner scenario: a failed renewal stops the provider and the job runs on the other one
- [ ] Runner scenario: the stop lifts once the fake login check passes on the quota timer; same for no login at startup
- [ ] Runner scenario: every provider stopped sleeps with no limit and resumes when one lifts
- [ ] The summary lists still-stopped providers with their sign-in command
