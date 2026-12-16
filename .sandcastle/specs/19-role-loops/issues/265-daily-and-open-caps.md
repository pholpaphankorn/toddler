---
title: Cap each role's new issues by a configurable count and window, and its open issues by a limit
labels: [toddler]
blocked_by: [263, 264]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

Config sets `issueCap` for each role: a `count` (default 10) and a `per` window of `day` (a local calendar day, the default), `hour` (a rolling hour) or `run` (one toddler run). Config also sets `openIssueLimit` (default 10), the number of a role's own open issues after which it files nothing new. A finding that passes the gate but is over either limit stays in the run's state and is offered again when the window opens, in the order it was found. Caps count only the role's own issues, so one role never uses another's allowance. Config also sets `adultIssueCap` (a `count` of 2 per local `day`) and `adultOpenLimit` (3). Adult issues are counted only against these two limits, and toddler issues only against the toddler cap and `openIssueLimit`. A decision issue and its follow-up are held together.

## Acceptance criteria

- [ ] With the defaults, the eleventh finding from one role on one local day is held and is not written that day.
- [ ] With the defaults, the third `adult` issue from one role on one local day is held, and a role with three open `adult` issues writes no new one.
- [ ] A role at its `adultOpenLimit` still writes its `toddler` issues.
- [ ] A held finding is written on the next local day, before any newer finding from the same role.
- [ ] With `per` set to `hour`, the window is a rolling hour, and with `run`, it resets at each toddler run.
- [ ] A role at `openIssueLimit` open issues writes nothing new, and the findings wait.
- [ ] A second role's findings are not held by the first role's cap.
- [ ] Changing `count`, `per` or `openIssueLimit` in config takes effect on the next run.
- [ ] Tests run a fixed clock across two local days and read the written issues back.
