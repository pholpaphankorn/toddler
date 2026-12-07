---
title: Transient forge, tracker and network failures in the run loop
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: open
---
## Question

**Given by phol (2026-12-07):** when the internet goes down, the run never ends and never parks an issue for it. It goes idle, like sleeping, checks whether the internet is back about every 5 minutes, and picks up where it left off when it is. Left to decide here: how "the internet is down" is told apart from a real forge or git failure, what the check is (`git ls-remote`, `gh api`, a plain connection), what a stage whose agent loses the network mid-run counts as, whether landing waits the same way, and what the run log says while it waits.

Today an error out of `fill()` (`forge.base`'s `git fetch`, `tracker.issues`, `forge.hasRequest`'s `gh pr list`, any of them past the 30 s command timeout) ends the whole run as a host error ([audit](141-failure-audit.md) risk 1). `landing.recheck()` doesn't: it catches per job. Decide which of these are transient (network down, `gh` rate limit or 5xx, an auth blip) and what the run does: retry with backoff inside the loop, skip this fill pass and try on the next wake, or sleep like a quota stop, and for how long before it is a real host error. Same question for landing's polls (a `gh` failure parks the issue today, and `workflow.test.ts` asserts it), a failed push classed as "refused", the `/refused/` match that catches `ECONNREFUSED`, and host git, which `HostError` treats as fatal (including an agent that breaks its worktree's git state). Also the base-ref lock collision: fill's and landing's `git fetch` can both take `refs/remotes/origin/main.lock` when the base just moved ([151](151-local-resources.md)). Avoiding rate limits in the first place (poll intervals) is [How often toddler polls outside servers](150-polling-margins.md); here, only what a rate-limit error does to the run. Decide the scenario tests (A) each answer adds to [How the overnight tests are built](146-overnight-tests.md).
