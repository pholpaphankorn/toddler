# Rate limits of the outside servers toddler polls

Research for [ticket 149](../../.sandcastle/specs/12-overnight-runs/issues/149-outside-server-limits.md) (spec 12, overnight runs). Researched 2026-12-07, against `main` at `7a67423`.

Question: for every outside server a run calls on a timer or once per pass, what is its documented (or observed) request limit, how many calls does toddler make against it in a busy night, and what error comes back when the limit is hit?

Method: toddler source (`src/runner.ts`, `src/fill.ts`, `src/landing.ts`, `src/forge.ts`, `src/quota.ts`, `src/scheduler.ts`, `src/providers/`, `src/process.ts`, `src/config.ts`); GitHub's REST and GraphQL rate-limit docs; the `gh` and `go-gh` source on `trunk`; the `openai/codex` source at `ddd1812a`; strings from the installed Claude Code 2.1.336 and Codex 0.174.0 binaries (read locally, nothing run). No live endpoint was called and no credentials were used.

Legend: **[doc]** official documentation. **[src]** first-party source code (toddler, gh, Codex). **[bin]** read out of a shipped binary that is not open source; it can change without notice. **[computed]** worked out from the code and the documented formulas, not measured. **[observed]** seen in a real run, not documented. **[unverified]** not documented and not checked.

---

## Answer table

"Busy night" means: GitHub forge, `maxParallelIssues: 10`, a backlog of 30 issues, `autoMerge: true`, defaults from `src/config.ts` (`pollIntervalMs` 120 s, `quotaReadGapMs` 120 s, `landingPollSeconds` 60). Numbers are per hour, worst case. How they are reached is under "toddler's call count" below.

| Server | Limit | toddler, worst calls/h | Headroom | Error when hit, and what toddler does |
|---|---|---|---|---|
| Claude `GET api.anthropic.com/api/oauth/usage` | **Not documented.** It returned 429 when toddler read it on every stage start, fill and poll **[observed, #46]**. Scope (token, account, IP) unknown. Claude Code itself reads it at most once a minute per token and, after a 429, waits `Retry-After` or else 5 min (max 1 h) **[bin]** | **30** (once per 120 s; one read per provider, shared by every caller) | Unknown. 30/h is half of Claude Code's own cadence (60/h), so probably fine **[unverified]** | HTTP 429. toddler throws `Claude usage query returned HTTP 429; run claude auth login for user:profile scope, or configure CLAUDE_USAGE_COMMAND`. The hint about scope is wrong for a 429. The error is cached for 120 s, the provider is stopped as "subscription usage could not be verified", running stages carry on, and the next good read lifts the stop. `Retry-After` is ignored. |
| Codex usage (`codex app-server` → `GET chatgpt.com/backend-api/wham/usage` or `/api/codex/usage`) | **Not documented**, none observed. Codex's client has no 429 handling or retry on this call **[src]** | **30** (one `app-server` spawn + one read per 120 s) | Unknown, no reports of a limit | Unknown. An HTTP error surfaces as a JSON-RPC error from `account/rateLimits/read`; toddler then stops Codex as "usage could not be verified", the same as Claude. |
| GitHub GraphQL (`gh pr list/create/merge`, `gh repo view`, `gh api graphql`) | **5,000 points/h per user** **[doc]**. Secondary: 2,000 points/min, 1 point per query, 5 per mutation; 60 s CPU/min; 100 concurrent (shared with REST) **[doc]** | **~1,900 points** (30 landing jobs × 60 polls + deliveries), or ~1,000 with 20 issues waiting to start (hasRequest). Each query costs 1 point **[computed]** | **~2.6×** hourly; per minute far under 2,000 | Primary: HTTP 200 with a GraphQL error **[doc]**; `gh` prints `GraphQL: API rate limit exceeded for user ID …` and exits 1 **[src; wording unverified]**. Secondary: 200 or 403 **[doc]**. In a **fill pass** the error ends the run as `host-error`. In **landing** it puts that issue on attention until the next run. |
| GitHub REST (`gh api repos/…`, `gh run view`) | **5,000 requests/h per user**, separate budget from GraphQL **[doc]**. Secondary: 900 points/min (GET 1, write 5), 80 content-creating requests/min and 500/h, 90 s CPU/min **[doc]** | **~1,100** with `issues: forge` (1 issue list + 1 `blocked_by` per waiting issue, per fill pass). **~60** with `issues: files` (only deliveries and CI log tails) | **~4.5×** (forge issues); ~80× (files) | 403 or 429, `x-ratelimit-remaining: 0` (primary) or a message naming the secondary limit, maybe `retry-after` **[doc]**. `gh api` prints `gh: <message> (HTTP 403)` and exits 1 **[src]**. Same toddler outcome as GraphQL. |
| GitHub content creation (`gh pr create`, `gh pr merge --auto`) | 80/min, 500/h **[doc]** | **~60** (2 per delivery, ~30 deliveries) | ~8× | Secondary-limit 403 as above. A failed `gh pr merge --auto` makes delivery `refused` → attention. |
| git over HTTPS/SSH to GitHub (`git fetch`, `git push`) | **No documented limit.** git traffic does not use the API budget; GitHub support says it is throttled (slower), not refused **[unverified, community answer]** | **~150** (1 fetch per fill pass + 1 fetch, 1 push per delivery) | No limit known | Unknown. A failed `git fetch` in a fill pass ends the run as `host-error`; a failed push makes delivery `refused` → attention. |

Headers: **neither `Retry-After` nor `x-ratelimit-reset` reaches toddler.** `go-gh` stores the response headers in `HTTPError.Headers` but `Error()` prints only status, message and URL, and `gh api` prints the body plus a `gh: …` line, not the headers unless run with `-i` **[src]**. toddler runs `gh` through `execFile` and sees only the exit code and stderr text (`src/process.ts`).

Biggest risk: the `hasRequest` cost grows with the backlog. Every fill pass runs one `gh pr list` per waiting issue that has no job yet. At ~50 fill passes an hour that is about 50 points per waiting issue per hour. A backlog of **~100 waiting issues would use the whole 5,000-point GraphQL hour** on its own **[computed]**.

---

## 1. Claude usage endpoint

- **[src]** `claudeAdapter.readUsage` (`src/providers/claude.ts`) sends `GET https://api.anthropic.com/api/oauth/usage` with the host's OAuth access token (`Authorization: Bearer`, `anthropic-beta: oauth-2025-04-20`). If the status is not OK it throws `Claude usage query returned HTTP <status>; run claude auth login for user:profile scope, or configure CLAUDE_USAGE_COMMAND`. That hint suits a 401/403 but not a 429.
- **[doc]** None. The endpoint is undocumented, so no published limit exists (see [weekly-usage-data.md](weekly-usage-data.md)).
- **[observed]** Before #46 (commit `ed201de`), "Every stage start, fill and poll refreshed quotas, so parallel runs hit Claude's usage endpoint often enough to get HTTP 429." With 10 parallel stages that could be several reads a minute. No rate or window was recorded, and no `Retry-After` value was logged.
- **[bin]** What Claude Code 2.1.336 does with the same endpoint (`fetchUtilization`):
  - On 429 or 403 it remembers the answer **per bearer token** ("`<status>` remembered for this bearer; not asking again for Ns"). It waits `Retry-After` when present, else `Er = 300000` (5 min), capped at `jt = 3600000` (1 h).
  - It caches a good body for 60 s (see [weekly-usage-data.md](weekly-usage-data.md)), so its own steady cadence is at most about 60 reads/h per token.
  - So Anthropic's own client treats the limit as something keyed to the token, and expects that `Retry-After` may be sent. Whether the server actually counts per token, per account or per IP is **[unverified]**.
- **Per minute or per hour?** **[unverified]**. Nothing says. Claude Code's 5 min default backoff hints at a short window, not an hourly one.
- **Do the sandboxed agents' calls count?** **Very likely not, because they don't make any.** toddler passes stages `CLAUDE_CODE_OAUTH_TOKEN` (`src/providers/claude.ts`) and never sets `CLAUDE_CODE_OAUTH_SCOPES`. **[bin]** For an env-var token Claude Code takes the scopes from `CLAUDE_CODE_OAUTH_SCOPES`, else `["user:inference"]` (`function nO(e=["user:inference"])`). It calls `/api/oauth/usage` only when the scopes include `user:profile` ([claude-login-facts.md](claude-login-facts.md)), and reads usage from the `anthropic-ratelimit-unified-*` headers on inference responses instead. The stages' inference calls fall under the subscription's usage windows, which is a different limit. **Caveat:** if the limit is per account, the user's own interactive Claude Code on the same account (with `/usage` or a statusline) shares it with toddler **[unverified]**.
- **[src] toddler's rate now:** `readUsage = throttled(fetchUsage)` allows one network read per provider per `quotaReadGapMs` (120 s) and returns the cached reading, or the cached error, in between. `Quotas.refresh` also merges overlapping refreshes. Every caller (fill, stage start, the `pollIntervalMs` poll, and `doctor` in its own process) goes through it, so the most is **30 reads/h**, whatever the parallelism. A different process (a second `toddler run`, `doctor`) has its own throttle and adds to that.

## 2. Codex usage endpoint

- **[src]** toddler spawns `codex app-server --listen stdio://` and sends `account/rateLimits/read` (`src/providers/codex.ts`). Each read starts a fresh process.
- **[src]** The app-server makes a fresh backend call per read with no cache ([weekly-usage-data.md](weekly-usage-data.md)). That call is `GET {base}/wham/usage` (ChatGPT path style) or `{base}/api/codex/usage` (Codex API style), `get_rate_limit_status` in [`backend-client/src/client/rate_limit_resets.rs`](https://github.com/openai/codex/blob/ddd1812a51f4aded35c3ec5446672474d5cb546b/codex-rs/backend-client/src/client/rate_limit_resets.rs). There is **no retry and no 429 handling** on this path; the only status the client checks is 401 ([`client.rs`](https://github.com/openai/codex/blob/ddd1812a51f4aded35c3ec5446672474d5cb546b/codex-rs/backend-client/src/client.rs)). **[bin]** Both paths are in the installed 0.174.0 binary.
- **[doc]** No published limit. **[observed]** No 429 seen so far.
- **toddler's rate:** the same throttle as Claude, **30 reads/h**.
- **Agents:** **[unverified]** whether `codex exec` stages call `/wham/usage`. The Codex TUI gets its numbers from response headers and from `account/rateLimits/updated` pushes ([weekly-usage-data.md](weekly-usage-data.md)).

## 3. GitHub (`gh`)

### Limits

From [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) and [GraphQL rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api) **[doc]**:

- **Primary REST:** "5,000 requests per hour" for a personal token or OAuth app (`gh`'s login is an OAuth app token). The budget is per user, so every other tool the user runs with their own login draws from the same pool.
- **Primary GraphQL:** "5,000 points per hour per user". It is separate from the REST budget. Cost of a query: add the requests each connection needs at its `first`/`last`, divide by 100, round, with a minimum of 1.
- **Secondary** (REST and GraphQL together where noted):
  - 100 concurrent requests (shared).
  - 900 points/min for REST: GET/HEAD/OPTIONS cost 1, POST/PATCH/PUT/DELETE cost 5.
  - 2,000 points/min for GraphQL: 1 per query, 5 per mutation.
  - 90 s CPU per 60 s, of which at most 60 s GraphQL.
  - 80 content-creating requests/min and 500/h.
- **What comes back:**
  - REST primary: 403 or 429 with `x-ratelimit-remaining: 0`; wait until `x-ratelimit-reset`.
  - REST secondary: 403 or 429 with a message naming the secondary limit, and `retry-after` if present; else wait at least a minute, then back off exponentially.
  - GraphQL primary: **status 200** with an error in the body and `x-ratelimit-remaining: 0`.
  - GraphQL secondary: 200 or 403.
  - There is no way to read how close you are to a secondary limit.

### What `gh` does with it

- **[src]** No retry, no rate-limit handling, no use of `Retry-After` or `x-ratelimit-reset` anywhere in `gh`'s API client ([`api/client.go`](https://github.com/cli/cli/blob/trunk/api/client.go)) or in `gh api` ([`pkg/cmd/api/api.go`](https://github.com/cli/cli/blob/trunk/pkg/cmd/api/api.go)).
- **[src]** `go-gh` ([`pkg/api/errors.go`](https://github.com/cli/go-gh/blob/trunk/pkg/api/errors.go)) builds errors like this:
  - `HTTPError` keeps `Headers`, but `Error()` prints only `HTTP <code>: <message> (<url>)`.
  - `GraphQLError.Error()` prints `GraphQL: <messages>`.
  - So `gh pr list`, `gh pr create`, `gh pr merge` and `gh repo view` print one of those two forms.
- **[src]** `gh api` still writes the response body to stdout, prints `gh: <message> (HTTP <code>)` to stderr (for GraphQL errors, the messages without a code), and returns `SilentError`. `--paginate` stops at the first failed page.
- **[doc]** [Exit codes](https://cli.github.com/manual/gh_help_exit-codes): 1 for any failure, 4 when authentication is required. A rate limit is therefore **exit 1**, the same as any other failure.
- **[unverified]** The exact message wording, for example `API rate limit exceeded for user ID <n>.` for the primary limit and `You have exceeded a secondary rate limit…` for the secondary one. These are the commonly reported GitHub texts, not checked here.
- **[src]** toddler (`src/process.ts`) runs `gh` with `execFile`. On a non-zero exit it rejects with `Command failed: gh …\n<stderr>`. toddler can tell a rate limit apart only by matching that text. It never sees the headers.

### Which `gh` commands toddler runs, REST or GraphQL

| Call (src/forge.ts, GitHub) | When | API | Cost |
|---|---|---|---|
| `gh api repos/{r}/issues?state=open&labels=…` (`tracker.issues`, `--paginate`) | every fill pass, `issues: forge` only | REST GET | 1 per 100 issues |
| `gh api repos/{r}/issues/{n}/dependencies/blocked_by` (`tracker.blocked`) | every fill pass, per waiting issue, `issues: forge` only | REST GET | 1 |
| `gh api repos/{r}/issues/{n}/comments` (`tracker.comments`) | each job start | REST GET | 1 |
| `gh pr list --head <branch> --state all --json state` (`hasRequest`) | every fill pass, per waiting issue with no job | GraphQL (not search: `--head` is not a search filter, [`pr/list/http.go`](https://github.com/cli/cli/blob/trunk/pkg/cmd/pr/list/http.go)) | 1 point **[computed]** |
| `gh pr list … --json url,state,headRefOid,mergeable,…,statusCheckRollup` (`poll`) | every `landingPollSeconds` (60 s), per landing job; once per approved job at run start (`recheck`, only without auto-merge) | GraphQL | ~1 point: (1 + 30 PRs + 30 check lists)/100 at the default `--limit 30` **[computed]** |
| `gh run view --job <id> --log-failed` | per failed Actions check, when CI fails | REST (Actions jobs and logs) | ~2 GETs **[unverified]** |
| `gh pr list … --json url,state` (`findRequest`) | per delivery | GraphQL | 1 |
| `gh pr create` | per delivery with no open PR | GraphQL query + mutation, content-creating | ~1 query + 1 mutation **[unverified count]** |
| `gh api repos/{r}` + `gh repo view --json viewerDefaultMergeMethod` | per delivery (auto-merge) | REST GET + GraphQL | 1 + 1 |
| `gh pr merge --auto --match-head-commit` (retried without `--auto` on "clean status") | per delivery | GraphQL query + mutation, content-creating | ~1 + 1 **[unverified count]** |
| `gh repo view --json defaultBranchRef` (`base()` without a branch) | once at run start (`src/main.ts`) | GraphQL | 1 |
| `gh api graphql` (`spec`, doctor "Spec children"), `gh repo view` / `gh api repos/{r}` / labels (doctor) | not part of a run's loop | GraphQL / REST | — |

## 4. git over HTTPS/SSH

- **[doc]** GitHub documents no limit for git fetch/push. The REST page does not say whether git traffic counts; only Git LFS has published limits (3,000 API requests/min authenticated), and toddler does not use LFS.
- **[unverified]** A GitHub Support answer quoted in [community discussion #44515](https://github.com/orgs/community/discussions/44515) says git operations do not use the API rate limit and have "dynamic limits that might result in slower clones" rather than failures.
- **[src] toddler's git calls:**
  - `git fetch <remote> <base>` once per fill pass (`forge.base(baseBranch)` in `Runner.fill`).
  - Once per delivery attempt (`Landing.deliver` loops on `moved`), and when a landing poll finds a host commit to prove.
  - `git push <remote> <sha>:refs/heads/<branch>` once per delivery.
- **[src] On failure:**
  - A rejected `forge.base` fetch inside `fill` propagates out of the run loop, so the run ends as `host-error`.
  - A rejected push makes delivery `refused`, which puts the issue on attention.

## 5. toddler's call count

### How often a fill pass runs

**[src]** `Runner.run` calls `fill()` at the top of **every** loop turn. The loop waits on `Promise.race` of every in-flight job (`work` or `land` promise) and, **only while a reservation is held** (`Scheduler.nextPollAt`: `held.size > 0`), a timer for the quota poll at `refreshedAt + pollIntervalMs`. After any wake it goes back to the top and fills again. So:

- **Slots full or nothing can start, stages running:** a fill pass every **120 s** (each quota poll), plus one each time a job's work or landing promise settles. Over an hour that is 30 from the poll, plus about 2 per job that finishes (work → approved, then land → landed), plus merge-fix rounds. Busy-night estimate: **~50 fill passes/h** **[computed]**.
- **Only landing jobs, no stage running:** no poll timer, so fill runs only when a landing job ends.
- **Nothing busy, held by quota:** sleep until the earliest reset + 60 s, at most 30 min (`RECHECK_MS`), so **≤ 2 fill passes/h**.
- **Stage starts** refresh quotas (`Scheduler.run`) but do not touch the forge. The `pollIntervalMs` poll itself only reads quotas.

### Per fill pass (`Runner.fill` → `candidates`)

`C` is the number of open issues that are not working, not landing, not finished and not on attention, and have no job record. With 30 issues and 10 working, `C` is at most 20.

| Call | GitHub, `issues: forge` | GitHub, `issues: files` (this repo) |
|---|---|---|
| `git fetch` | 1 | 1 |
| issue list (REST) | 1 | 0 (local files) |
| `hasRequest` `gh pr list` (GraphQL) | C (≤ 20) | C (≤ 20) |
| `blocked_by` (REST) | C (≤ 20) | 0 (local) |
| quota read | throttled, ≤ 1 per provider per 120 s | same |

The calls run one after another (`await` in a `for` loop), so a pass uses one connection at a time and about 41 requests in a few seconds. That is far below 900 or 2,000 points/min.

### Per landing job (`Landing.follow`)

- **[src]** One `gh pr list` (GraphQL, ~1 point) per `landingPollSeconds` (60 s), so **60/h per job** for as long as CI and auto-merge take.
- Plus `gh run view` per failed Actions check when CI fails.
- Plus, per delivery: 1 `git fetch`, 1 `git push`, 1 `findRequest`, maybe 1 `pr create`, 1 REST + 1 GraphQL for the merge method, 1 `pr merge`. That is about 5 GraphQL, 1 REST and 2 content-creating requests.
- Landing takes no slot (`landingJobs` is separate from `maxParallelIssues`). With 30 issues, **up to 30 can be landing at once** if CI is slow or stuck.

### Busy-night totals (per hour, worst case)

Issues trade off between "waiting" (costing C × fill passes) and "landing" (costing 60 each). With 30 issues:

- **GraphQL:**
  - All 30 landing: 30 × 60 = 1,800, plus ~30 deliveries × ~5 = 150, so **≈ 1,900 points**.
  - 10 working + 20 waiting: 20 × 50 = 1,000 points.
  - Mixed cases fall in between.
  - Budget 5,000, so **headroom ≈ 2.6×**.
- **REST:**
  - `issues: forge`: 50 × (1 + 20) = 1,050, plus deliveries and comments, so **≈ 1,100**.
  - `issues: files`: **≈ 60**.
  - Budget 5,000.
- **Content-creating:** ≈ 60/h against 500/h.
- **Concurrency:** ≤ 30 landing polls + 1 sequential fill + parallel `gh run view` per failed check. That stays below 100, though 30 landing loops started together would poll in lock-step.
- **Quota endpoints:** 30/h each (Claude, Codex).
- **git:** ≈ 50 fetches (fill) + 30–60 fetches and 30 pushes (landing), so **≈ 150 operations**.

### Scaling

- **`hasRequest`:** ~50 points per waiting issue per hour. A 100-issue backlog makes it ~4,500 points/h and runs out the GraphQL hour **[computed]**.
- **`blocked_by`:** costs the same per waiting issue against REST when `issues: forge`.
- **Landing:** each issue costs 60 points/h, so 80 landing issues would run out the budget on their own.
- **Other users of the budget:** the user's own `gh`/IDE use comes out of the same per-user budgets.

---

## Open points

1. The Claude usage endpoint's real limit, window and key are unknown. To find them, log the status, `Retry-After` and any `x-ratelimit-*`/`anthropic-ratelimit-*` headers the next time toddler gets a 429. Claude Code's 5 min default backoff hints at a short window.
2. Exact `gh` error wording for each GitHub limit, and the real point cost of the `poll` query, are unmeasured. A `rateLimit { cost }` probe or `gh api rate_limit` (free) would settle them.
3. Whether `codex exec` stages call `/wham/usage` is unverified.
