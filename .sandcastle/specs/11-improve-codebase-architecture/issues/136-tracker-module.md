---
title: The Tracker gets its own module and owns closing and branch names
labels: []
blocked_by: [135]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

The Tracker interface, the files tracker, its issue-file parsing and the close-file helper move out of the forge module into a tracker module of their own. The GitHub and GitLab trackers stay inside their forge, which builds them, because they share its client. One function still picks forge and tracker from config.

The Tracker owns closing. `close(number, reviewedSha)` returns the SHA to deliver. The files tracker gets git through its constructor and builds the "Close local issue N" commit on the reviewed SHA in a temporary worktree, as Landing does today; a path that isn't a real file inside the repository is still refused and needs attention. The GitHub and GitLab trackers return nothing, because the request's `Closes #n` line closes the issue when it merges. Landing calls the Tracker and loses its own close step.

The Tracker also names an issue's branch, `toddler/local-N` or `toddler/issue-N` exactly as today, so Runner's `local()` goes and resumed jobs still find their branches.

The behaviour of a run does not change.

## Acceptance criteria

- [ ] Runner and Landing have no `config.issues` comparison. `Runner.local()` and Landing's close step are gone.
- [ ] `tracker.test.ts` holds the files tracker tests moved from `forge.test.ts` and the close-commit tests moved from the workflow tests (already closed, frontmatter rewrites, a bad path refused). These run on real git with no Runner.
- [ ] Landing's workflow tests still show that the SHA the Tracker's close returns is the one that gets merged and delivered.
- [ ] The workflow fixture's fake tracker has `branch` and `close`, and Runner and Landing never see `config.forge` or `config.issues`.
- [ ] `grep` finds no `config.forge` or `config.issues` comparison outside the config, kit, forge and tracker modules and the forge/tracker picker.
- [ ] The full test suite passes.
