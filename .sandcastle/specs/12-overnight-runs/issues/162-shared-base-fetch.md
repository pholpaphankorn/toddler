---
title: One shared base fetch, and base-ref locks retried
labels: []
blocked_by: [154, 179]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Fill and landing share one base fetch: a caller that asks while a fetch is in flight waits for it and shares its result. On `cannot lock ref`, the fetch retries every few seconds for up to 1 minute, and a lock file over 10 minutes old is deleted, so a stray IDE fetch or a killed git doesn't stop the run. Only non-network git on the main repo (a corrupt repo, a full disk) is a host error that ends the run.

A network or forge failure of the base fetch already goes through the run's retry policy (offline pause from #163, backoff and the 1 h limit from #164). Keep it there: do not add a separate sleep-and-retry loop for base fetches. A first attempt did, and merged with that policy one runner test looped forever, printing hundreds of MB, so it was dropped (its branch is kept as `toddler/old-162`).

## Acceptance criteria

- [ ] Runner scenario: fill and landing asking at once cause one fetch
- [ ] Scenario on a real repo: a fresh `.lock` held by someone else is waited out; one older than 10 minutes is deleted and the fetch succeeds
- [ ] A network failure of the base fetch is not a host error, and is handled by the existing offline and backoff rules
- [ ] The full suite finishes: no runner scenario retries a failing fetch without end
