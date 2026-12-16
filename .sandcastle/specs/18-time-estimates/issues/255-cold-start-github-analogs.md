---
title: Look up comparable GitHub pull requests for issues with no similar history
labels: [toddler, parallel-safe]
blocked_by: [253]
parent: 18
status: closed
---

## Parent

[Time estimates](../spec.md)

## What to build

When fewer than 3 finished issues pass a similarity threshold, or the task type has never been done in the project, a read-only sandboxed agent searches GitHub for up to 5 comparable merged pull requests: same language, similar task. Each comes back with a link, why it is similar, files changed, lines added and removed and open-to-merge hours. The forge token stays out of the sandbox. toddler's host checks each link with its own forge access and drops any that do not exist, did not merge, or whose diff stats do not match. The median change size becomes minutes through the fit of log minutes on log lines. Open-to-merge hours are shown as a note only.

## Acceptance criteria

- [ ] The lookup runs only when the similarity threshold or the task-type condition holds.
- [ ] The sandbox receives no forge token.
- [ ] A link that does not exist, a pull request that did not merge and a diff whose stats do not match are dropped.
- [ ] The surviving analogs give an estimate with basis "analogs" and their links.
- [ ] Open-to-merge hours appear only as a note and never in the minutes.
- [ ] Results are cached by the issue text's hash.
- [ ] Tests use a fake GitHub response and read back the estimate and the dropped links.
