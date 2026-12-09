---
title: Waits that never end: landing polls and commands with no time limit
labels: [wayfinder:grilling, adult]
blocked_by: []
parent: 12
status: open
assignee: phol
---
## Question

From the [audit](141-failure-audit.md) (risk 6): landing polls forever when CI never finishes or auto-merge never fires, and the install, format and verify commands run with no timeout and ignore the abort signal, so a hung verify blocks every landing behind it. Also, a run whose providers are all stopped "unverified" sleeps in 30-minute loops forever. Decide, for each, a limit (time or polls), what happens when it is hit (needs attention, a merge fix round, killing the command, ending the run), and whether sandcastle's 600 s idle timeout on a quiet agent should change. Decide the scenario tests it adds to [How the overnight tests are built](146-overnight-tests.md).
