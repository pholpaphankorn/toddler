---
title: Which stage failures go back to the agent in the same run
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: open
---
## Question

Using the failure audit, decide which stage failures stop parking the issue and are handled inside the run instead, and how. In particular:

- **Uncommitted files after implementation**: toddler commits what the agent left (as it already commits the formatter's output), the implementer gets another round with a note, or the reviewer is told. Which one, and what keeps junk or secrets out of a host commit.
- The other after-stage checks (no commits, branch moved, formatter or verify failing, an unparseable review report, sandbox install or setup failing, idle timeout): retry, send back to the agent with the failure, or needs attention.
- How many in-run retries before it really needs phol, and whether they count as review rounds.
- What **Needs attention** is left holding, so the glossary entry stays true.
- The scenario tests (A) each answer adds to [How the overnight tests are built](146-overnight-tests.md).
