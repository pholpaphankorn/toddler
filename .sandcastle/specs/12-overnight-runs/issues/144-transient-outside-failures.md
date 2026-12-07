---
title: Transient forge, tracker and network failures in the run loop
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: open
---
## Question

Today an error out of `fill()` (`forge.base`, `tracker.issues`, `forge.hasRequest`) or `landing.recheck()` ends the whole run as a host error. Decide which of these are transient (network down, `gh` rate limit or 5xx, an auth blip) and what the run does: retry with backoff inside the loop, skip this fill pass and try on the next wake, or sleep like a quota stop, and for how long before it is a real host error. Same question for landing's polls and for host git, which `HostError` treats as fatal today. Decide the scenario tests (A) each answer adds to [How the overnight tests are built](146-overnight-tests.md).
