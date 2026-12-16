---
title: Write a finding as an issue file in the role's findings spec
labels: [toddler]
blocked_by: [229]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

The files tracker learns to write. When a finding passes the gate, the host writes it as an issue file in the role's own findings spec, creating that spec on the role's first finding. The host numbers the file one above the highest issue number in use, under a lock, so two writes never take the same number. The host lands the file through the landing setting (spec 16), the same as its other commits: a request, or a direct push to the base branch when the setting is `push`. The file's label comes from the labelling rule in spec 19: `toddler`, or `adult` for a hands-on or decision issue. Nothing an agent writes reaches the base branch.

## Acceptance criteria

- [ ] A finding written to a fixture repository becomes one issue file under the role's findings spec, with the finding's title, steps, expected, actual and acceptance criteria.
- [ ] The file's number is one above the highest number in use across all specs.
- [ ] Two findings written in the same run get two different numbers.
- [ ] The file carries the label the labelling rule gives it (`toddler` or `adult`) and the role's `found-by` label, and no other label.
- [ ] The commit is made by the host, and no agent session writes the file.
- [ ] With the landing setting at `request`, the file arrives in a request; with `push`, it lands on the base branch directly.
- [ ] The test reads the written file back from the fixture repository.
