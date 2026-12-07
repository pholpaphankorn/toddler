---
title: Every way a run ends early, parks an issue, or hangs today
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: open
assignee: claude (research subagent)
---
## Question

Read the code (and sandcastle's, in `node_modules/@ai-hero/sandcastle`) and list every path by which an unattended `toddler run` today (a) ends before the backlog is done, (b) parks an issue as needs attention, or (c) stops making progress without ending. For each: where it is thrown or reached, what triggers it in practice, whether an agent or toddler could get past it without phol, and how a test could inject it.

Cover at least: errors out of `fill()` and `landing.recheck()` reaching `run`'s catch (forge, tracker, `gh`/`glab`, network); `HostError` from host git; `RankingError`; every after-stage check in `Stage.runIn` (uncommitted files, branch moved, no commits, reviewer moved commits, merge fix checks, formatter, verify); sandbox create, install and setup failures; sandcastle's idle timeout (600 s default) and completion timeout; an unparseable review report; the review and merge fix caps; quota reads that fail for hours; provider limits; logins expiring; unhandled promise rejections and anything in `main.ts` that exits; a preserved worktree or stale lock the next stage or run trips on; the Mac sleeping.
