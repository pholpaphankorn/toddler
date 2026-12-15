---
title: Why Claude quota reads fail after the first issue
labels: [wayfinder:task, adult]
blocked_by: []
parent: 6
status: closed
---
## Question

Reproduce or reconstruct (from `.sandcastle/logs/`, `toddler doctor`, the Keychain entry's `expiresAt` vs run timestamps) why the Claude usage read works during a run's first issue and fails on the next. Suspected: the Keychain access token expires and toddler never refreshes it ([quota.ts](../../../../src/quota.ts) `nativeClaudeToken`), then `Quotas.disable` keeps Claude stopped for the run. Confirm or refute with evidence; record the failing HTTP status and timings. Also say whether the same cause explains needing `claude auth login` daily. No fix beyond a trivial one.

## Answer

Answered 2026-12-15 from the headless-toddler plan of 2026-12-15 and the research in [claude-login-facts](../../../../docs/research/claude-login-facts.md); not reproduced from logs.

- **Cause:** the host login's access token lasts 8 hours and toddler's quota read never refreshed it, so a usage read returns HTTP 401 once it expires and `Quotas.disable` keeps Claude stopped for the run. The same expiry explains needing `claude auth login` daily, since the host CLI renews only when it is itself run.
- **Already fixed in host mode:** a usage read refused with 401 now runs the host login check on the quota-read timer, and an expired login is renewed with one minimal print-mode request (commit `d7a4084`). Host mode needs nothing more.
- **Server mode avoids it:** a setup token lasts one year and is never renewed by toddler ([issue 312](312-claude-server-login-from-a-setup-token.md)). That token cannot read the usage endpoint (no `user:profile` scope), so quota comes from stage streams ([issue 313](313-claude-quota-from-stage-streams.md)).
- Open evidence gap: the failing status and timings were not captured from a real log. Host mode is covered by the tests added with `d7a4084`; if the 401 symptom returns on a laptop, capture the failing status and timings from that run's logs. The server-mode setup token never reads the usage endpoint, so the live smoke cannot see it.
