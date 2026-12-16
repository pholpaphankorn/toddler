---
title: Show the active Parent Controls rules in doctor
labels: [toddler]
blocked_by: [242]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

`doctor` shows one row for each active rule: internet, the block and allow lists, localhost, Keychain, and the blanked env keys. Each row names the file that set it, the project's config or the machine-wide file, and says when no rule is set. The rows read the same resolved rules a run uses, so the check and the run cannot disagree.

## Acceptance criteria

- [ ] With no `parentControl` key in either file, `doctor` shows the default row and says so.
- [ ] With a rule set in the machine-wide file only, its row names that file.
- [ ] Each rule has one row, and a rule the stricter file set shows that file.
- [ ] A test covers one row per rule, reading the same resolved rules as the run.
