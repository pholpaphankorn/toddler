---
title: Local landing goes ahead past phol's uncommitted edits
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Local landing drops its `git status --porcelain` refusal. It compares the landed paths (`git diff --name-only <base> <sha>`) against dirty, staged and untracked paths, leaving out ignored files. No overlap: `git merge --ff-only`. An overlap, or `--ff-only` refusing: the job waits on the landing loop. It is not `refused`, has no landing-stuck clock, logs once and `RunOutcome` lists it. Once phol commits the edits, the existing `moved` flow takes over. Toddler never stashes, commits, resets or deletes phol's files. The start-up "commit or stash" check is removed for every forge. The files tracker reads issues and specs from the base ref new worktrees start from, never the working tree: `origin/<base>` for GitHub and GitLab, `refs/heads/<base>` for `forge: none`. It reuses fill's shared base fetch (offline: the last one fetched), with no fetch of its own. So a half-written issue file is never built, and with a remote forge an issue counts only once it is pushed.

## Acceptance criteria

- [ ] Real-repo test: landing succeeds with unrelated uncommitted edits, which are untouched afterwards
- [ ] Real-repo test: an overlapping edit makes the job wait, and it lands once the edit is discarded
- [ ] `toddler run` starts on a dirty tree
- [ ] Real-repo test: an uncommitted issue file is not read by the files tracker
- [ ] Real-repo test: with a remote forge, an issue committed but not pushed is not read; a close commit merged on the remote is seen without a pull
- [ ] Real-repo test: with `forge: none`, switching the checkout to another branch doesn't change which issues are read
- [ ] The summary lists jobs waiting on uncommitted base edits
