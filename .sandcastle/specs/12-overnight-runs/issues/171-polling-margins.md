---
title: Polling margins and quota read failures
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Every outside server is called at no more than half its limit. `hasRequest` is asked once per issue per run and remembered; requests toddler opens itself are known without asking. `landingPollSeconds` defaults to 120, with a floor of 30. Quota read gap and poll interval stay at 120 s, fixed. A quota 429 waits for `Retry-After`, or 240 s without one; the provider is stopped for new stages until then, the message says "rate limited", and the response's rate-limit headers are logged once. Quota reads that keep failing sleep with no limit, logging `[quota] <provider> unverified since <time>` once an hour; `RunOutcome` names the providers quota-unverified.

## Acceptance criteria

- [ ] Runner scenario: over several fill passes, `hasRequest` is asked once per issue
- [ ] Config validation: `landingPollSeconds` defaults to 120 and rejects values under 30
- [ ] Unit test: a 429 waits for `Retry-After` (else 240 s), says "rate limited" and logs headers once
- [ ] Runner scenario: failing quota reads log `unverified since` hourly and the summary names the provider
