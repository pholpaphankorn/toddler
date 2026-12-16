---
title: Send every loop's forge calls through the one shared request budget
labels: [toddler, parallel-safe]
blocked_by: [266]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

Every forge read and write from any loop goes through the forge's existing fetch lock and cooldown. The finder loop cannot call the forge around them, because a finder session holds no forge token. Together the loops therefore stay inside the limit that the implement-review loop already keeps, instead of each loop keeping its own. Requests a sandbox makes to other hosts are outside this budget and stay with the sandbox controls work.

## Acceptance criteria

- [ ] A testing finder run and an implement-review run in the same toddler run share one forge budget.
- [ ] With a counting fake forge, the total calls from both loops never exceed the limit one loop alone keeps.
- [ ] A cooldown started by one loop holds back the other loop's forge calls.
- [ ] No finder session receives a forge token.
- [ ] Tests run both loops against the counting fake forge and read the call count back.
