---
title: What a night uses up on the Mac: disk space, git locks, memory and CPU
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: closed
assignee: claude (research subagent)
---
## Question

**Given by phol (2026-12-07):** disk space must not run out over a night. Whatever toddler creates for an issue is cleaned up once it is done with that issue.

Read the code (`src/`, and sandcastle in `node_modules/@ai-hero/sandcastle`) and find out:

- **Disk space (first priority).** Everything a stage or an issue leaves on disk: worktrees under `.sandcastle/worktrees`, each worktree's `node_modules` and build output from install, the issue branches (local and remote), sandbox homes and temp dirs, preserved worktrees after a failure, logs, `state.json`. For each: when it is created, when it is removed today (on landing, on needs attention, on a crash, never), and roughly how big it gets for this repo. What cleanup would mean "done with the issue" for each outcome (landed, needs attention, interrupted run, crashed run), and what must be kept (a preserved worktree phol needs to inspect?). What happens today when the disk fills mid-run.
- **git lock files.** All worktrees share one `.git`. Which host git commands can run at the same moment (the fill pass's `git fetch`, landing's pushes and merges, toddler's commits and resets, agents committing in their worktrees), whether toddler serializes any of them, and whether a collision ("Unable to create '….lock': File exists") is possible and what it does today (`HostError` ends the run?).
- **Memory and CPU.** What one stage costs (the agent CLI, `npm ci`, formatter, verify) and whether `maxParallelIssues: 10` can overload a laptop enough to trip timeouts or make verify flaky.

Answer with a table: resource, what uses it, when it is freed today, the risk overnight, and how a test could inject it (a full disk, a held lock).

## Answer

Research subagent, 2026-12-07, by reading the code (`src/`, sandcastle) and measuring this repo locally; no `toddler run`, no provider credentials. Findings: `docs/research/local-resources.md` on the unmerged branch [`research/local-resources`](https://github.com/pholpaphankorn/toddler/blob/research/local-resources/docs/research/local-resources.md), with a table per outcome (landed, needs attention, interrupted, crashed) of what can go and what must stay.

**Disk: a normal stage leaves nothing; space leaks slowly over many nights.**

| Resource | What uses it | When freed today | Overnight risk |
|---|---|---|---|
| Stage worktree `.sandcastle/worktrees/toddler-local-N` (~2 MB + 60 MB `node_modules`) | Every stage | End of stage if `git status` is clean; a dirty one is kept and reused only by that issue's next stage; toddler never deletes one | Peak low (10 at once, < 1 GB); leak medium: kept and crash-left worktrees of issues that never run again stay forever |
| Verify worktree `toddler-verify-N-<sha>` + branch (~62 MB) | Landing's verify | End of verify if clean; branch delete best effort; a dirty one is never reused (SHA in the name) | Low here (verify leaves the tree clean, measured); medium where verify writes unignored files |
| Seatbelt home and temp (`$TMPDIR/sandcastle-seatbelt-*`, 16 MB npm cache re-downloaded each stage) | Every sandbox | When the sandbox closes; a crash leaves it to macOS | Low |
| Local branches `toddler/local-N` | First stage | Never (37 today, all landed) | Clutter |
| Remote branches | Landing push | GitHub's delete-on-merge (inferred; origin has no `toddler/*`); local `origin/toddler/*` refs go stale, fetch never prunes | None |
| Logs, `state.json` | Every stage / save | Never | Low: logs 1.2 MB; `state.json` 1.1 MB for 39 jobs, 93% saved verify output, rewritten whole on every save |

- **Disk full:** no free-space check. The run ends at the next state save or host git write, fairly cleanly (in-flight stages still close and free their space).
- **Keep:** a dirty preserved worktree's files and the issue branch while it needs attention; its `node_modules` can go (the next stage reinstalls). A start-up sweep could clear crash leftovers; sweeping `$TMPDIR` is only safe with the stale-lock PID check ([148](148-dead-run-leftovers.md)).
- **git locks: low risk.** Everything is per worktree or branch except the base's tracking ref: fill's and landing's `git fetch` can collide on `refs/remotes/origin/main.lock` when the base just moved (fill: run ends; landing: issue parked). `gc --auto` colliding with a formatter commit is possible but very unlikely (441 loose objects, threshold 6,700). The only serialization: landing delivers one issue at a time.
- **CPU and memory: slow, not broken.** `npm test` takes 28 s on ~2.7 cores; Claude CLI ~0.3–0.4 GB. At 10 parallel on this 8-core 16 GB Mac, ~3× slower, maybe swapping; no toddler timeout comes close. Realistic failure: two sleep-based tests flaking under load (`tests/plan.test.ts:165`, `tests/workflow.test.ts:656`).
- **Not checked:** the GitHub delete-branch-on-merge setting itself, Codex CLI memory, a real 10-way load test (extrapolated from one serial run).
