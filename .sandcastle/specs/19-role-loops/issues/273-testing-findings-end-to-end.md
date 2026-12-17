---
title: Test a testing session end to end, from charter to written issue
labels: [toddler]
blocked_by: [260, 261, 264, 265, 272]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

One automated test runs the whole testing path with a fake agent: a session picks a charter, returns a finding block, the shape check and replay pass, the dedupe and caps allow it, and the finding is written as an issue. The test runs against a scratch repository whose test is seeded to fail, so the replay has a real failure to see.

## Acceptance criteria

- [ ] A fake testing session on a scratch repository with a failing test writes exactly one issue.
- [ ] The issue carries its fingerprint, its repro and the reproduce-then-pass criterion.
- [ ] Running the same session a second time writes nothing new, because the dedupe skips the open issue.
- [ ] The test reads the written issue back from the scratch repository's tracker.
- [ ] A second fake session whose finding quotes a decided base line writes a `toddler` issue, and one whose undecided finding is in an askBefore class writes one `adult` decision issue and one follow-up blocked by it.
