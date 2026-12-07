---
title: The rate limits of every outside server toddler polls, and how close a night comes to them
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: closed
assignee: claude (research subagent)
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

## Answer

Research subagent, 2026-12-07, by reading code, docs and the CLIs' source; no real endpoint was called. Findings: `docs/research/outside-server-limits.md` on the unmerged branch [`research/outside-server-limits`](https://github.com/pholpaphankorn/toddler/blob/research/outside-server-limits/docs/research/outside-server-limits.md). Busy night assumed: GitHub forge, 10 parallel issues, backlog of 30, auto-merge, defaults.

| Server | Limit | toddler, worst calls/h | Headroom | Error and what toddler does |
|---|---|---|---|---|
| Claude `/api/oauth/usage` | Undocumented; 429 when read on every stage start, fill and poll (#46) | 30 (one per 120 s, shared) | Unknown; Claude Code itself reads ≤60/h per token, so likely fine (unverified) | 429; toddler's message wrongly blames the `user:profile` scope and ignores `Retry-After`; Claude stops "unverified" for 120 s, running stages carry on |
| Codex usage (`/wham/usage` via `codex app-server`) | Undocumented, none seen | 30 | Unknown | Unknown; a failed read stops Codex the same way |
| GitHub GraphQL (`gh pr list/create/merge`, `gh repo view`) | 5,000 points/h per user; 2,000/min; 100 concurrent | ~1,900 (landing polls + deliveries) | ~2.6× | 200 with error body; `gh` prints `GraphQL: …`, exit 1 |
| GitHub REST (`gh api`, `gh run view`) | 5,000/h, separate; 900 points/min | ~1,100 with GitHub issues, ~60 with file issues | ~4.5× | 403/429, exit 1 |
| Content creation (`pr create`, `pr merge --auto`) | 80/min, 500/h | ~60 | ~8× | 403; delivery refused, issue needs attention |
| git fetch/push | None documented (said to slow down, not refuse; unverified) | ~150 | — | Unknown; a failed fetch in fill ends the run, a failed push parks the issue |

- Any `gh` limit error in a fill pass (`hasRequest`, issue list, `blocked_by`) ends the run as `host-error`; in landing it parks only that issue.
- `gh` never prints `Retry-After` or `x-ratelimit-reset`: toddler sees exit 1 and stderr only.
- A fill pass runs at the top of every loop turn: ~50/h while stages run (every quota poll plus each job finishing), only on landing ends when only landing jobs remain, ≤2/h when quota-stopped.
- Sandboxed Claude agents very likely never call the usage endpoint (env token is inference-only), but if the limit is per account, phol's own Claude Code shares it (unverified).
- Scaling: each issue waiting to start costs ~50 GraphQL points/h through `hasRequest` (a ~100-issue backlog exhausts the hour); each landing job ~60 points/h.
- Not checked: exact GitHub error wording, the landing-poll query's real point cost, requests per `gh pr create`/`merge`/`run view`, whether `codex exec` agents call the usage endpoint, the Claude 429's window (log its headers on the next 429 to settle it).
