---
title: How often toddler polls outside servers, and the margin it keeps under their limits
labels: [wayfinder:grilling, adult]
blocked_by: [149]
parent: 12
status: closed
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

## Answer

Grilled with phol, 2026-12-09. Builds on [the rate limits research](149-outside-server-limits.md).

**The rule, for every outside server** (GitHub, GitLab, the Claude and Codex quota endpoints, git): never at the limit, always under half of it. A limit of one call every x s means toddler calls at most every 2x s. A budget of x calls (GitHub's 5,000 GraphQL points/h) means everything together, toddler, the agents' own `gh`/`glab` and phol, stays under x/2, so toddler keeps its own share well below that. Where a limit is undocumented, the provider's own CLI's highest rate stands in for it.

**Per poll:**

- **Quota reads** (`quotaReadGapMs`, `pollIntervalMs`): stay at 120 s. Claude Code reads at most once a minute, so 120 s is the 2x. Both stay fixed: not user-settable, not in the README.
- **Landing polls**: one poll per pull or merge request, as today, but every **120 s** by default (`landingPollSeconds`, 60 today). Batching all landing polls into one query is not done: not needed under the rule with `maxParallelIssues: 10`.
- **`hasRequest`** (per-issue `gh pr list`, GitLab merge-request list): cut, not slowed. Asked once per issue per run, the answer remembered for the run; toddler knows the requests it opens itself. Only a request someone opens by hand on a `toddler/` branch mid-run is missed. This removes the backlog-size ceiling (~100 waiting issues exhausted GitHub's hour).
- Rough busy night on GitHub after this: ~300 points/h landing (10 requests), ~300 deliveries, a few dozen request checks: ~650/h against the 2,500 line.
- **GitLab**: same rule and same calls. GitLab.com allows ~2,000 authenticated API requests/min per user (from its docs, not re-checked here); toddler's few per minute are far under half. A self-managed GitLab may set lower limits toddler can't read: same defaults, and a rate-limit error is handled as [the transient failures ticket](144-transient-outside-failures.md) decided.

**Config**: `landingPollSeconds` stays settable; its floor rises from 10 to **30** (README updated with the 120 default).

**A 429 from a quota endpoint** (Claude or Codex; toddler calls them over HTTP, so it sees headers, unlike `gh`): the next read waits for `Retry-After`, or 240 s (2× the read gap) without one; the provider stays stopped for new stages until then, running stages carry on; the message says "rate limited" (not the `user:profile` scope it blames today); the response's rate-limit headers are logged once, to settle the real window. A `gh`/`glab` rate-limit error stays as [144](144-transient-outside-failures.md) decided (sleep to the reset).

**Tests** added to [How the overnight tests are built](146-overnight-tests.md):

- (A) Runner scenario: over many fill passes, `hasRequest` is asked once per issue per run (counted on the fake forge); a request toddler opened itself is still known without asking.
- (A) Runner scenario: with defaults, each landing request is polled every 120 s on the fake clock, not faster.
- Quota unit tests: a 429 with `Retry-After: 300` means no read before 300 s, the provider stopped for new stages, the message says "rate limited"; without `Retry-After` the wait is 240 s; rate-limit headers logged once.
- Config unit tests: `landingPollSeconds` 29 refused, 30 accepted, default 120.
- (C) smoke run: nothing added; the local origin has no limits.
