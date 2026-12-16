---
title: Hold a branch that edits the Parent Controls rules for phol to merge
labels: [toddler]
blocked_by: [242]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

When an issue's branch changes the `parentControl` key in `.sandcastle/config.json`, the issue lands only after phol merges it by hand. It uses the hold landing setting from spec 16: the request is opened and left for phol to merge. The check runs as part of landing and needs no reviewer. An issue that does not change the key lands as usual.

## Acceptance criteria

- [ ] An issue whose branch edits the `parentControl` key is held for phol and is not merged by toddler.
- [ ] An issue whose branch does not touch the key lands as it does today.
- [ ] The held issue names the reason in its status: the rules are waiting for phol to merge.
- [ ] A test covers an edit to the key and an edit elsewhere in the same config file.
