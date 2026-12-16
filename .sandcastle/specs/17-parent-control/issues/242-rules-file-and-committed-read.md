---
title: Read the parent controls rules from the committed config and a machine-wide file
labels: [toddler]
blocked_by: [240]
parent: 17
status: closed
---

## Parent

[Parent controls](../spec.md)

## What to build

Add the `parentControl` key to `.sandcastle/config.json` and a machine-wide `parent-control.json` in toddler's per-user config folder. Both are read from the committed state of the base branch, never from an agent's worktree. When both set a rule, the stricter one wins: a host on either block list is blocked, `internet` is off if either says off, `localhost` and `keychain` are on only if neither turns them off, and when either sets an allow list only hosts on every set allow list are allowed. With no key in either file, toddler behaves as it does today. The shape is `internet` ("on" or "off"), `blockSites`, `allowSites`, `localhost` and `keychain`, with `*.` allowed at the start of a host. The rules are checked when config loads, and a bad value is refused with its file and field named.

## Acceptance criteria

- [ ] With no `parentControl` key in either file, a run behaves as before this spec.
- [ ] A rule set only in the machine-wide file applies to a project that has no key.
- [ ] For each field, when the two files disagree, the stricter value is the one a run uses.
- [ ] A branch that edits the rules does not change the rules a run reads, which come from the base branch.
- [ ] A bad value, such as `internet` set to a word other than on or off, is refused at load, naming the file and field.
- [ ] A test covers the project file alone, the machine file alone, both, and neither.
