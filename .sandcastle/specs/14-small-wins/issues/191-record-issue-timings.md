---
title: Record when each issue was picked, when each stage ran, each wait, and when it landed
labels: [toddler]
blocked_by: []
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build

toddler appends one line per event to a timing history in the project's local state folder: when an issue was picked, each stage's start and end with its role, provider and model, each wait for quota or for landing with its reason, and when the issue landed. For a forge adult issue, it also records when the issue opened and when it closed. The history is not committed, and cleanup never deletes it. A failure to write it is logged and never stops a run.

## Acceptance criteria

- [ ] A run appends a `picked` line when it starts an issue.
- [ ] Each stage writes a `stage-start` and a `stage-end` line with its role, provider and model.
- [ ] A quota wait and a landing wait each write a start and an end line, and the quota wait names its reason.
- [ ] An issue that lands writes a `landed` line.
- [ ] A forge adult issue writes `opened` when first seen and `closed` when seen closed.
- [ ] A files-tracker adult issue writes no open or close times.
- [ ] Lines are in order and each carries the issue number and the time in UTC milliseconds.
- [ ] The history is not committed, and cleanup leaves it in place.
- [ ] A write failure is logged and the run carries on.
- [ ] Tests run a fake run and read the history lines back.
