---
title: Stop an idle run only when no role loop has work left
labels: [toddler]
blocked_by: [331]
parent: 23
status: closed
---

## Parent

[Wait for role loops](../spec.md)

## What to build

An idle run with role work left waits for that work to end, then checks the backlog again and builds any new toddler issues. It stops with "no available issues" only when no role session is running, none is due and no finding is in the gate. The night summary prints one line for a run that waited: the minutes it waited and the issues the roles wrote, named by role. A run with only the implementation loop stops at once, with its summary unchanged.

## Acceptance criteria

- [ ] An idle run with a running role session waits for it to end, then rechecks the backlog before it stops.
- [ ] An issue a role writes during the wait is built in the same run.
- [ ] A role that writes nothing lets the run stop once, with "no available issues".
- [ ] A run with only the implementation loop enabled stops at once when the backlog is empty, as the existing workflow tests assert.
- [ ] The night summary prints one line with the minutes waited and the issues written, only for a run that waited.
- [ ] Any doc that says a run stops when no issue is ready is updated to name the role wait.
