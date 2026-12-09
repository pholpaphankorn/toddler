---
title: Uncommitted changes on the checked-out base branch during a local run
labels: [wayfinder:grilling, adult]
assignee: phol
parent: 12
status: closed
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

## Answer

Grilled with phol, 2026-12-09. Toddler leaves phol's uncommitted files alone: it never stashes, commits, resets or deletes them. Checked in a scratch repo: `git merge --ff-only` keeps unrelated unstaged, staged and untracked files, and refuses without changing anything when the landed commits touch a dirty file.

- **Local landing** (`NoneForge.deliver`): the `git status --porcelain` refusal goes. Before merging, toddler compares the paths the landed commits change (`git diff --name-only <base> <sha>`) with phol's dirty, staged and untracked paths. No overlap: plain `git merge --ff-only`, as today. No stash ever, so a crash can't leave edits half-moved.
- **Ignored files stay disposable** and are not in the overlap check. A landed commit that stops ignoring a path and adds a file there overwrites phol's ignored copy (rare; accepted). The other direction loses nothing: adding a pattern to `.gitignore` leaves tracked files alone. Untracking a file (`git rm --cached`) deletes phol's unedited copy, whose content is in history; an edited one overlaps and waits.
- **Overlap** (or `--ff-only` refusing anyway): the job **waits**. It is not `refused`, never needs attention, and does not start the 3 h `landing-stuck` clock ([147](147-waits-that-never-end.md)). The log says `waiting: <base> has uncommitted edits to <paths>` once; the end-of-run summary lists the job; other issues run and land. It is retried on landing's normal loop (`landingPollSeconds`), with no timer or setting of its own. Once phol stashes or discards the edits, it lands. Once phol commits them, the base has moved: the existing `moved` flow merges the base into the issue branch in a throwaway worktree and verifies again; a merge fix round happens only on a conflict or a failed verify.
- **Start-up check:** "Commit or stash repository changes…" is removed for every forge. Worktrees are made from commits, so uncommitted files never reach a sandbox.
- **The `files` tracker reads issues from the base branch's commit**, not the working tree, for every forge: a half-written, uncommitted issue file is never picked up, and uncommitted edits to an issue's status are not seen. Committed means ready to build.

**Scenario tests (A)**, on a real git repo in a temp dir since they test git's behaviour: unrelated dirty, staged and untracked files: the job lands and the files are unchanged; overlap with a dirty file: the job waits, logs once, is not parked, and lands once the edit is cleared; phol commits the overlapping file: `moved`, merge flow, lands (merge fix round on a conflict); `toddler run` starts on a dirty tree; the `files` tracker doesn't see an uncommitted issue file. **Smoke step (C)**: before the run, leave an uncommitted edit on `main` and an uncommitted new issue file; the run starts, never builds that issue, lands the rest, and both files are byte-identical at the end.
