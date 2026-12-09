---
title: What toddler cleans up after an issue, and when
labels: [wayfinder:grilling, adult]
blocked_by: [151]
assignee: phol
parent: 12
status: closed
---
## Question

**Given by phol (2026-12-07):** disk space never runs out over a night; whatever toddler creates for an issue is cleaned up once it is done with that issue.

With [What a night uses up on the Mac](151-local-resources.md) in hand (a normal stage leaves nothing; the leaks are kept and crash-left worktrees with their `node_modules`, dirty verify worktrees, local `toddler/*` branches, stale `origin/toddler/*` refs, `state.json` growing with saved verify output), decide:

- For each outcome (landed, needs attention, interrupted run, crashed run), what toddler deletes and when: the stage and verify worktrees, a preserved worktree's `node_modules` vs its files, the local and remote issue branch, stale tracking refs (`git fetch --prune`?).
- Whether the next run sweeps leftovers from a dead run on start-up, and how that ties to the stale-lock check in [A run that dies or is killed](148-dead-run-leftovers.md).
- Whether `state.json` keeps verify output for landed jobs, or drops or caps it.
- Whether toddler checks free disk space (before a stage, at start) and what it does when it is low: wait, clean, or needs attention.
- Whether this repo's two sleep-based tests that flake under load (`tests/plan.test.ts:165`, `tests/workflow.test.ts:656`) get fixed as part of this spec.
- The scenario tests (A) and smoke steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).

## Answer

Grilled with phol, 2026-12-09. Every delete is best effort: a failure is logged and never stops the issue or the run.

- **Landed:** toddler deletes the issue's kept stage worktree, its local branch `toddler/local-N`, any verify worktree and its branch, and the tracking ref `origin/toddler/local-N`. On a forge it also deletes the remote branch itself once the request is merged ("already gone" is success), so nothing hangs on GitHub's delete-on-merge setting. Verify worktrees are always thrown away after verify, clean or dirty (the SHA in the name means they are never reused).
- **Needs attention:** the worktree and branches stay for phol to inspect; `git clean -fdX` drops only ignored files (`node_modules`, build output, ~60 MB). They go when the issue lands, or at the next start-up sweep once it is closed or out of the backlog.
- **Interrupted or crashed run:** nothing is deleted then; the next run's start-up sweep handles it.
- **Start-up sweep:** after the stale-lock check ([148](148-dead-run-leftovers.md)) shows no live run, delete every `toddler-verify-*` worktree and branch, and the worktree and branches of every issue that landed, is closed or is no longer in the backlog; then `git worktree prune`. Keep the worktrees of jobs that will resume, and those needing attention (`git clean -fdX`). `$TMPDIR/sandcastle-seatbelt-*` is left to macOS: it can belong to a toddler run in another repo, which this repo's lock can't see.
- **`state.json`:** saved verify output is cleared once the job lands or the merge fix round has used it; a landed job keeps only its outcome. No cap (the output is already a log tail).
- **Free disk space:** before starting each stage, toddler reads free space on the repo's volume. Under 5 GB (fixed, no config) it runs the start-up sweep; still under, it starts no new stage, lets running stages finish, and waits like offline: checks every 5 min, logs `waiting: low disk (N GB free)`, carries on once space is back. The run never ends and no issue needs attention for it.
- **Flaky tests:** the two sleep-based tests that flake under load (`tests/plan.test.ts:165`, `tests/workflow.test.ts:656`) are fixed in this spec as one small issue: fake clock or an awaited event instead of the sleep.

**Scenario tests (A)**: a landed job's worktree, local branch, verify worktree, tracking ref and remote branch are deleted (a remote already gone is fine; a failed delete is logged and the run carries on); a job needing attention keeps worktree and branches and is `git clean -fdX`'d; the start-up sweep after a fake crash deletes verify and landed or closed leftovers and keeps resumable and needs-attention ones; `state.json` holds no verify output after landing or after the merge fix used it; low disk (fake free-space reader under 5 GB): the sweep runs, no new stage starts, a running stage finishes, the run waits on the fake clock and carries on when space returns. **Smoke steps (C)**: once the backlog is done, `.sandcastle/worktrees` holds only needs-attention worktrees, with no `node_modules`; no `toddler/*` local branch is left for a landed issue; the flaky origin has no `toddler/*` branches; the same holds after the `kill -9` and rerun step. Low disk is covered by (A) only.
