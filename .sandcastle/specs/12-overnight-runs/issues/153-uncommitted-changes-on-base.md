---
title: Uncommitted changes on the checked-out base branch during a local run
labels: [wayfinder:grilling, adult]
assignee: phol
parent: 12
status: open
---
## Question

**Given by phol (2026-12-09):** with `forge: none`, phol may plan on `main` (the base branch, checked out) and leave it uncommitted while a run goes on. That must not stop the run or park an issue: toddler should land around the uncommitted files and leave them as they were.

Today two places stop on it:

- **Run start**: `toddler run` refuses to start on any `git status --porcelain` output (`src/main.ts`, "Commit or stash repository changes…"), for every forge.
- **Local landing**: `NoneForge.deliver` (`src/forge.ts`) returns `refused` when the base is checked out with uncommitted changes, which landing turns into **needs attention** (`AttentionError("refused")`), so the issue is parked for the night.

A new commit on the base is already handled: `deliver` answers `moved`, landing merges the base into the issue branch in a throwaway worktree, verifies again and retries the fast-forward; a conflict is a merge fix round.

Decide:

- How the fast-forward goes past uncommitted files: just drop the check and let `git merge --ff-only` refuse only when the landed commits touch a dirty or untracked path (git keeps unrelated changes, staged or not); or `git stash` / merge / `stash pop`; or something else. Weigh what can lose or mangle phol's edits: a `stash pop` that conflicts, untracked files, a crash between stash and pop.
- What happens when the landed commits touch a file phol has uncommitted edits to (likely with `issues: files`, where the close commit edits the issue file phol may be planning in): wait and retry later, needs attention, or something else. Toddler never commits, discards or overwrites phol's edits.
- Whether the start-up check stays, is dropped, or only applies to some forges, and why it exists (worktrees are made from commits, so uncommitted files never reach a sandbox).
- The scenario tests (A) and smoke steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).
