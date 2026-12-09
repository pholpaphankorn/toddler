---
title: Transient forge, tracker and network failures in the run loop
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: closed
assignee: phol
---
## Question

**Given by phol (2026-12-07):** when the internet goes down, the run never ends and never parks an issue for it. It goes idle, like sleeping, checks whether the internet is back about every 5 minutes, and picks up where it left off when it is. Left to decide here: how "the internet is down" is told apart from a real forge or git failure, what the check is (`git ls-remote`, `gh api`, a plain connection), what a stage whose agent loses the network mid-run counts as, whether landing waits the same way, and what the run log says while it waits.

Today an error out of `fill()` (`forge.base`'s `git fetch`, `tracker.issues`, `forge.hasRequest`'s `gh pr list`, any of them past the 30 s command timeout) ends the whole run as a host error ([audit](141-failure-audit.md) risk 1). `landing.recheck()` doesn't: it catches per job. Decide which of these are transient (network down, `gh` rate limit or 5xx, an auth blip) and what the run does: retry with backoff inside the loop, skip this fill pass and try on the next wake, or sleep like a quota stop, and for how long before it is a real host error. Same question for landing's polls (a `gh` failure parks the issue today, and `workflow.test.ts` asserts it), a failed push classed as "refused", the `/refused/` match that catches `ECONNREFUSED`, and host git, which `HostError` treats as fatal (including an agent that breaks its worktree's git state). Also the base-ref lock collision: fill's and landing's `git fetch` can both take `refs/remotes/origin/main.lock` when the base just moved ([151](151-local-resources.md)). Avoiding rate limits in the first place (poll intervals) is [How often toddler polls outside servers](150-polling-margins.md); here, only what a rate-limit error does to the run. Decide the scenario tests (A) each answer adds to [How the overnight tests are built](146-overnight-tests.md).

## Answer

Grilled with phol, 2026-12-09. Outside failures never park an issue or end the run unless only phol can fix them. The run goes **Offline** (new glossary term) when it can't reach the forge.

**Telling offline from a real failure.** After any failed outside call (a network git command or `gh`), toddler sends one plain HTTPS request to the forge's host, with no auth. If there's no response, the run is offline. Any HTTP response means the network is up and the failure is real (see below). An expired login therefore can't look like offline. With a files tracker and forge `none`, there is nothing to check.

**While offline.** No stage starts and landing pauses, so no agent spends tokens. Stages already running are left to finish or fail. Only toddler's own check repeats, every 5 minutes, with no limit. When it passes, the next fill pass carries on where it left off.

**Real failures while the network is up.**

| Failure | What the run does |
|---|---|
| Rate limit (`API rate limit exceeded`, `secondary rate limit`, 429) | Sleeps until the reset from `gh api rate_limit`, or 15 min if that call fails too. |
| 5xx, timeout, anything unknown | Skips it for this pass: fill skips that issue, landing skips that poll. It's retried with backoff (1, 2, 4… up to 15 min). The same call failing nonstop for 1 h ends the run, with the reason. |
| Auth (`gh auth login`, 401, `Bad credentials`) | Ends the run right away, with the reason. It blocks every issue, not one. |

**A stage that fails while offline** (its agent lost the network) doesn't count toward `failedStages` (from [143](143-agent-fixable-failures.md)). It re-runs as it was once the network is back.

**Refused.** `refused` means only a real rejection from the forge: `! [rejected]`, `remote rejected`, a protected branch, or 403 / `permission denied` on a push or merge. The bare `/refused/` match goes, so `ECONNREFUSED` no longer counts. Every other push, request or auto-merge failure goes through the rules above. A poll failure inside landing retries on the next poll instead of parking the issue, and the `workflow.test.ts` assertion that it parks is reversed.

**Host git.** Network git (`fetch`, `push`, `ls-remote`) goes through the rules above. Git in an issue's worktree (an agent broke its git state) is a stage failure: toddler removes and recreates the worktree from the branch, and the failure counts toward `failedStages`. Only non-network git on the main repo (a corrupt repo, a full disk) stays a `HostError` that ends the run.

**Base-ref lock.** One fetch of the base is shared. If a fetch is already running when fill or landing asks, the caller waits for it and uses its result, so toddler never collides with itself. A lock held by something else (an IDE auto-fetch, a git killed mid-fetch): on `cannot lock ref`, toddler retries every few seconds for up to 1 min. If the lock file is still there and more than 10 min old, toddler deletes it and fetches. The run never stops for it.

**Run log.** One line on going offline (the time and the failing call's error), one every hour (`still offline, 2 h`), and one when it's back (`back online after 47 min, resuming`). The end-of-run summary shows the total time spent offline and in rate-limit sleeps.

**Scenario tests (A) for [146](146-overnight-tests.md).**
1. Offline in fill: `git fetch` fails and the check fails. No stage starts, the check runs every 5 min, the network is back after 3 h, and the backlog lands with nothing parked.
2. Offline mid-stage: once the network is back, the stage re-runs with `failedStages` unchanged.
3. Offline in landing: the push and polls fail, the issue isn't `refused`, and it lands once the network is back.
4. Rate limit in fill: the run sleeps until the `rate_limit` reset (15 min when that call fails too), then carries on.
5. 5xx on `gh pr list` for one issue: it's skipped with backoff while the others start. One hour of nonstop failure ends the run with the reason.
6. Expired `gh` login: the run ends right away with the reason.
7. `ECONNREFUSED` on a push isn't `refused`; `! [rejected]` is.
8. An agent breaks its worktree's git: the worktree is recreated, the failure counts as a stage failure, and the run goes on.
9. Fill and landing fetch the base at once: one fetch, no lock error. A stale lock older than 10 min is deleted and the fetch goes ahead.
