---
title: Quotas answers through reading and stops, and keeps its maps private
labels: []
blocked_by: [133]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

Nothing outside Quotas reads its internal maps any more. Quotas answers two questions: `reading(provider)` gives the provider's last good reading, and `stops(provider)` gives its current stops as `{ model?, reason, kind }`, where `kind` is `"stop"`, `"unverified"` (a failed read) or `"permanent"` (no login). The maps behind them (`values`, `disabled`, `disabledModels`, `unverified`, `permanent`) become private.

The Scheduler's wake plan and ranking, and `toddler plan`'s text and `--json`, use the two answers. Their output does not change: same wake times and details, same ranking, same plan text and JSON.

## Acceptance criteria

- [ ] Quotas' five maps are private, and nothing outside `quota.ts` reads or writes them, tests included.
- [ ] Tests that asserted on `quotas.disabled` or `quotas.disabledModels` assert on `quotas.stops(...)` instead. The plan test that added to `unverified` by hand causes a failed read through the injected `read` instead.
- [ ] New tests: `stops` reports a provider-wide stop, a per-model stop, a failed read as `unverified` and a lost login as `permanent`; `reading` is undefined before the first good read.
- [ ] `toddler plan` and `toddler plan --json` print the same as before for the existing plan tests.
- [ ] The full test suite passes.
