---
title: How often toddler polls outside servers, and the margin it keeps under their limits
labels: [wayfinder:grilling, adult]
blocked_by: [149]
parent: 12
status: open
assignee: phol
---
## Question

**Given by phol (2026-12-07):** polling outside servers too fast causes avoidable errors in a night. To be safe, poll at about half the rate a server allows, for example a quota read every 120 s where the limit is one per 60 s. Landing polls may need the same.

With the limits and call counts from [The rate limits of every outside server toddler polls](149-outside-server-limits.md), decide:

- The interval for each poll: quota reads (`quotaReadGapMs`, `pollIntervalMs`, both 120 s today), landing polls (`landingPollSeconds`, 60 s today, per job), and the per-issue `gh pr list` in every fill pass. Is "2× the limit" the rule for all of them, and where the limit is shared across calls (GitHub's hourly budget), how it is split between landing, fill and the agents' own `gh` use.
- Whether calls are cut instead of slowed (one `gh pr list` for all branches per fill pass instead of one per issue; one landing poll for all jobs).
- Whether the intervals stay user-settable in config, and what floor config validation enforces.
- What a 429 or `gh` rate-limit error does when it still happens: wait for the reset it names, or back off. (How the run treats it as a transient failure is [Transient forge, tracker and network failures in the run loop](144-transient-outside-failures.md); this ticket only makes it rare.)
- The scenario tests (A) it adds to [How the overnight tests are built](146-overnight-tests.md).
