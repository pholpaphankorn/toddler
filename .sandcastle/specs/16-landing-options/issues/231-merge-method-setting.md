---
title: Choose merge, squash or rebase for requests and for pushes
labels: [toddler]
blocked_by: [230]
parent: 16
status: closed
---
## Parent

[Landing options](../spec.md)

## What to build

Add a `mergeMethod` setting that takes `merge`, `squash` or `rebase`. It applies to both landing modes that toddler lands an issue by:

- **Request** (`request`): the method is passed to the forge when auto-merge is enabled and when the merge is made directly. On GitHub this is a flag on the merge call. On GitLab squash is a flag on the merge call; rebase needs its own call, which is checked on a real project before it is built.
- **Push** (`push`): toddler rebuilds the issue's branch on the base with the method in the issue's own worktree, runs `verify` on the rebuilt commit with no agent, and pushes the exact rebuilt SHA. A conflict in the rebuild goes through a merge fix round, as a conflicting base does today.

When the setting is absent, a request uses the forge's default for the signed-in user, as it does today, and a push lands the branch as it is. The setting has no effect on `hold`, where phol merges by hand.

`doctor` refuses a method the repository does not allow for requests, and names the method in the message.

## Acceptance criteria

- [ ] With `mergeMethod: squash` and `landing: request`, the merge lands on the base as a squash merge.
- [ ] With `mergeMethod: squash` and `landing: push`, the base gets one commit for the issue, the rebuilt SHA is verified, and that SHA is pushed.
- [ ] With `mergeMethod: rebase` and `landing: push`, the issue's commits land on the base linearly, and the rebuilt tree matches the reviewed tree plus any base changes the host merge already brings in.
- [ ] A rebuild that conflicts starts a merge fix round and counts against the same limit as a conflicting base.
- [ ] With the setting absent, a request merges with the forge's default and a push lands the branch as it is, as today.
- [ ] `mergeMethod` on `hold` is accepted and has no effect on the landing.
- [ ] `doctor` refuses a method the repository does not allow for requests and names the method.
- [ ] Each supported method on GitHub and GitLab is covered by a table-driven test of the request adapter with raw responses, including one unsupported method.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
