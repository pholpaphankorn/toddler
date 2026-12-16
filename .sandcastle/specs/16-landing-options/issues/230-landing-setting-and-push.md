---
title: Land approved issues by pushing to the base, with one combination table
labels: [toddler]
blocked_by: [229]
parent: 16
status: closed
---
## Parent

[Landing options](../spec.md)

## What to build

Add the `landing` setting with its three values: `request`, `hold` and `push`. A project that sets `push` on GitHub or GitLab gets each approved issue's verified commit pushed straight to the base branch, with no request opened. Each issue keeps its own local branch and worktree, cleaned up the way request landings are today. A conflict with the base goes through the host merge and merge fix rounds, as it does for a request. A base that refuses the push becomes needs attention, with the forge's words as the reason, and is never retried or rebased.

Config loading and `doctor` read one table of valid combinations of `forge`, `issues` and `landing`. A refused combination gets the same message from both. `doctor`'s forge row shows the landing mode. A config that sets only the old `autoMerge` still loads, with `true` read as `request` and `false` as `hold`. A config that sets both is refused.

## Acceptance criteria

- [ ] With `landing: push` on a GitHub project, an approved issue's commit is on the base branch and no request is opened for it.
- [ ] The same run leaves the issue's local branch and worktree in place until cleanup, as for a request landing.
- [ ] A base that has moved while the issue waited is merged into the branch before the push; a clean merge needs no agent.
- [ ] A conflict with the base starts a merge fix round, counted against the same limit as a request landing.
- [ ] A base that refuses the push ends the issue in needs attention with the forge's words, and nothing is force-pushed or rebased.
- [ ] Every row of the combination table loads or is refused with its message, and `doctor` refuses the same rows with the same message.
- [ ] A config with only `autoMerge` loads as `request` or `hold`; a config with both keys is refused.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
