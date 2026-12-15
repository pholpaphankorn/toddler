---
title: Choose merge, squash or rebase for the requests toddler merges
labels: [toddler]
blocked_by: [230]
parent: 16
status: open
---
## Parent

[Landing options](../spec.md)

## What to build

Add a `mergeMethod` setting that takes `merge`, `squash` or `rebase`. It applies to the requests toddler merges, the `request` landing: on GitHub the method is passed when auto-merge is enabled and when the merge is made directly; on GitLab squash is a flag on the merge call, and rebase is checked on a real project before it is built. When the setting is absent, the forge's default for the signed-in user applies, as it does today. It has no effect on `hold`, where phol merges by hand, or on `push`, which lands the verified commits as they are.

`doctor` refuses a method the repository does not allow, with the forge's own name for the method in the message.

## Acceptance criteria

- [ ] With `mergeMethod: squash`, a request toddler merges lands on the base as a squash merge.
- [ ] With the setting absent, the request merges with the forge's default, as it does today.
- [ ] `mergeMethod` on `hold` or `push` is accepted and has no effect on the landing.
- [ ] `doctor` refuses a method the repository does not allow and names the method.
- [ ] Each supported method on GitHub and GitLab is covered by a table-driven test of the request adapter with raw responses, including one unsupported method.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
