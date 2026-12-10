---
title: The test suite does not print toddler's run output
labels: []
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

`npm test` prints only the test results. Today Runner scenario tests let toddler's own console lines through (`[issue #1] needs attention …`, `[quota] … stopped …`, `[run] sleeping until …`, `[run] woke`). They show up in the TAP output, so a failing verify tail looks like a real run went wrong, and they push the real failure further out of the tail.

Tests that run the Runner keep its console output out of the test output. A test that checks what toddler prints still sees it, and a failing test can still show it.

## Acceptance criteria

- [ ] `npm test` output holds no `[issue …]`, `[quota]`, `[run]` or `[cleanup]` lines from toddler itself
- [ ] Tests that assert on toddler's printed lines still pass and still check those lines
- [ ] No test's behaviour or count changes: the same tests pass, fail and skip as before
