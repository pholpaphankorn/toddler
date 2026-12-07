---
title: Every way a run ends early, parks an issue, or hangs today
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: closed
assignee: claude (research subagent)
---
## Question

Read the code (and sandcastle's, in `node_modules/@ai-hero/sandcastle`) and list every path by which an unattended `toddler run` today (a) ends before the backlog is done, (b) parks an issue as needs attention, or (c) stops making progress without ending. For each: where it is thrown or reached, what triggers it in practice, whether an agent or toddler could get past it without phol, and how a test could inject it.

Cover at least: errors out of `fill()` and `landing.recheck()` reaching `run`'s catch (forge, tracker, `gh`/`glab`, network); `HostError` from host git; `RankingError`; every after-stage check in `Stage.runIn` (uncommitted files, branch moved, no commits, reviewer moved commits, merge fix checks, formatter, verify); sandbox create, install and setup failures; sandcastle's idle timeout (600 s default) and completion timeout; an unparseable review report; the review and merge fix caps; quota reads that fail for hours; provider limits; logins expiring; unhandled promise rejections and anything in `main.ts` that exits; a preserved worktree or stale lock the next stage or run trips on; the Mac sleeping.

## Answer

Research subagent, 2026-12-07, by reading the code only (`src/` and sandcastle 0.14.0); nothing was run. Findings: `docs/research/overnight-failure-audit.md` on the unmerged branch [`research/overnight-failure-audit`](https://github.com/pholpaphankorn/toddler/blob/research/overnight-failure-audit/docs/research/overnight-failure-audit.md). Each finding cites code and says how a test could inject it. Most likely first, for phol's setup (GitHub forge, files tracker, auto-merge):

1. **A network blip ends the run.** Each fill pass runs `git fetch` (`forge.base`), and `gh pr list` for each unstarted issue (`hasRequest`), outside `attend`. One failure, or one call past the 30 s command timeout, becomes a host error that ends the run. This happens hundreds of times a night.
2. **Claude's login expires mid-run.** The Keychain access token handed to sandboxes lasts about 8 hours and is never renewed. Quota reads then fail and stop Claude as "unverified". If Codex is stopped too, the run sleeps in 30-minute loops forever.
3. **The Mac sleeps.** There is no `caffeinate`. On wake the network is often down, which leads back to 1.
4. **Transient failures park issues for the night.** A parked issue is skipped for the rest of the run, and a stage is retried only when its provider has become unavailable. A failed push is classed as "refused", and so is any message containing "refused" (`ECONNREFUSED`). `gh` poll failures in landing park the issue too, and a test asserts it.
5. **Failures an agent could fix park with no retry:** uncommitted files, no commits, formatter or verify failing, an unreadable review verdict, a flaky `npm ci`.
6. **Hangs that never end:** landing polls with no limit (CI never finishes, auto-merge never fires). Install, format and verify run with no timeout and ignore the abort signal, so a hung verify also blocks every landing behind it.
7. **A dead run leaves `runner.lock` behind**, so the next run refuses to start. SIGHUP from closing the terminal is enough. An agent that breaks its worktree's git state ends the whole run through `HostError`.

Corrections: `landing.recheck()` catches each job's error and doesn't end the run. Sandcastle's completion timeout is never reached. Not verified: the Mac sleep and timer behaviour, and a signal arriving during `createSandbox`.
