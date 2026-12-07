---
title: Transient forge, tracker and network failures in the run loop
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: open
---
## Question

Today an error out of `fill()` (`forge.base`'s `git fetch`, `tracker.issues`, `forge.hasRequest`'s `gh pr list`, any of them past the 30 s command timeout) ends the whole run as a host error ([audit](141-failure-audit.md) risk 1). `landing.recheck()` doesn't: it catches per job. Decide which of these are transient (network down, `gh` rate limit or 5xx, an auth blip) and what the run does: retry with backoff inside the loop, skip this fill pass and try on the next wake, or sleep like a quota stop, and for how long before it is a real host error. Same question for landing's polls (a `gh` failure parks the issue today, and `workflow.test.ts` asserts it), a failed push classed as "refused", the `/refused/` match that catches `ECONNREFUSED`, and host git, which `HostError` treats as fatal (including an agent that breaks its worktree's git state). Decide the scenario tests (A) each answer adds to [How the overnight tests are built](146-overnight-tests.md).
