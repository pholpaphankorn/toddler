---
title: The rate limits of every outside server toddler polls, and how close a night comes to them
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: open
---
## Question

For every outside server a run calls on a timer or per pass, find its documented (or observed) request limit and how many calls toddler makes against it in a busy night, so [How often toddler polls outside servers](150-polling-margins.md) can set each interval with margin.

Cover at least:

- **Claude usage endpoint** (`quota.ts` `fetchUsage`): the limit behind the 429 that led to `quotaReadGapMs: 120_000` (#46). Is it per token, per account, per minute? Do the sandboxed agents' own calls count against it?
- **Codex usage endpoint**: its limit, if any is known.
- **GitHub** for `gh` (`forge.ts`): the primary REST and GraphQL limits for a user token, the secondary limits (per-minute points, concurrent requests, content-creating requests), what `gh` prints and exits with when it hits each, and whether `Retry-After` / `x-ratelimit-reset` reach toddler. Which `gh` commands toddler runs use REST and which GraphQL.
- **git over HTTPS/SSH** to GitHub (`git fetch` in every fill pass, `git push`): any limit.
- **toddler's call count**: per fill pass (`git fetch`, one `gh pr list` per unstarted issue in `hasRequest`), per landing poll (`landingPollSeconds: 60`, per job, how many `gh` calls each), per quota poll (`pollIntervalMs: 120_000`), at `maxParallelIssues: 10` with a backlog of ~30 issues. How often does a fill pass run when nothing is free?

Answer with a table: server, limit, toddler's calls per hour at worst, headroom, and the error each limit produces.
