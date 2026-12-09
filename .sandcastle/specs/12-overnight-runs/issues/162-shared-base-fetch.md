---
title: One shared base fetch, and base-ref locks retried
labels: []
blocked_by: [154]
parent: 12
status: open
---
## Parent

[Overnight runs](../spec.md)

## What to build

Fill and landing share one base fetch: a caller that asks while a fetch is in flight waits for it and shares its result. On `cannot lock ref`, the fetch retries every few seconds for up to 1 minute, and a lock file over 10 minutes old is deleted, so a stray IDE fetch or a killed git doesn't stop the run. Only non-network git on the main repo (a corrupt repo, a full disk) is a host error that ends the run.

## Acceptance criteria

- [ ] Runner scenario: fill and landing asking at once cause one fetch
- [ ] Scenario on a real repo: a fresh `.lock` held by someone else is waited out; one older than 10 minutes is deleted and the fetch succeeds
- [ ] A network failure of the base fetch is not a host error
