---
title: Online forge failures: rate limits, backoff and expired logins
labels: []
blocked_by: [163]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

While online: a forge rate limit sleeps the run until the reset from `gh api rate_limit`, or 15 minutes if that fails too. A transient error (5xx, timeout, unknown) skips only that issue or poll, backing off 1, 2, 4… up to 15 minutes per call; 1 hour of nonstop failure of the same call ends the run with the reason. An expired `gh` or `glab` login ends the run at once with the reason. `RunOutcome` gains the time spent in rate-limit sleeps and the CLI prints it.

## Acceptance criteria

- [ ] Runner scenario: a rate limit sleeps until the reset on the fake clock, then the run lands everything
- [ ] Runner scenario: an unknown error on one issue's call backs off without holding up other issues
- [ ] Runner scenario: the same call failing nonstop for 1 h ends the run with the reason
- [ ] Runner scenario: an auth failure ends the run at once with the reason
