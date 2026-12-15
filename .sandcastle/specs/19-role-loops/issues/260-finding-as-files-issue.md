---
title: Write a finding as an issue file in the role's findings spec
labels: [toddler]
blocked_by: [229]
parent: 19
status: open
---

## Parent

[Role loops](../spec.md)

## What to build

The files tracker learns to write. When a finding passes the gate, the host writes it as an issue file in the role's own findings spec, creating that spec on the role's first finding. The host numbers the file one above the highest issue number in use, under a lock, so two writes never take the same number. The host commits the file to the base branch through the same landing setting as its other commits. Nothing an agent writes reaches the base branch.

## Acceptance criteria

- [ ] A finding written to a fixture repository becomes one issue file under the role's findings spec, with the finding's title, steps, expected, actual and acceptance criteria.
- [ ] The file's number is one above the highest number in use across all specs.
- [ ] Two findings written in the same run get two different numbers.
- [ ] The file carries the `toddler` label and the role's `found-by` label.
- [ ] The commit is made by the host, and no agent session writes the file.
- [ ] The test reads the written file back from the fixture repository.
