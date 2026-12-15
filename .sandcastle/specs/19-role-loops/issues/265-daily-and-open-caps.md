---
title: Cap each role at 10 new issues a local day and at 10 open issues
labels: [toddler]
blocked_by: [263, 264]
parent: 19
status: open
---

## Parent

[Role loops](../spec.md)

## What to build

Each role files at most 10 issues per local day, and the number is set in config. A role also files nothing new while 10 of its own issues are open. A finding that passes the gate but is over either limit stays in the run's state and is offered again the next day, in the order it was found. Caps count only the role's own issues, so one role never uses another's allowance.

## Acceptance criteria

- [ ] The eleventh finding from one role on one local day is held and is not written that day.
- [ ] A held finding is written on the next local day, before any newer finding from the same role.
- [ ] A role with 10 open issues writes nothing new, and the findings wait.
- [ ] A second role's findings are not held by the first role's cap.
- [ ] The default of 10 is set in config and a changed value takes effect on the next run.
- [ ] Tests run a fixed clock across two local days and read the written issues back.
