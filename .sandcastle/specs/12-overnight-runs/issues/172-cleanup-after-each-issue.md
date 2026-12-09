---
title: Cleanup after each issue
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Every delete is best effort and logged; a failed delete never stops an issue or the run. A landed issue's kept stage worktree, local branch, verify worktree and branch, tracking ref and (on a forge, once merged) remote branch are deleted; a remote branch already gone counts as success. Verify worktrees are removed after every verify, clean or dirty. An issue that needs attention keeps its worktree and branches, but its ignored files are cleaned (`git clean -fdX`). `state.json` clears saved verify output once a job lands or its merge fix round has used it.

## Acceptance criteria

- [ ] Runner scenario: after a landing, no worktree or `toddler/*` branch of that issue is left
- [ ] Runner scenario: a needs-attention issue keeps its worktree and branches but no ignored files
- [ ] Runner scenario: no verify worktree is left after a passing or failing verify
- [ ] A failing delete is logged and the run carries on
- [ ] `state.json` holds no verify output for landed jobs
