---
title: Apply approved planning changes through tracker adapters
labels: [toddler]
blocked_by: [280, 261]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

The host applies an approved planning change set through the configured files, GitHub or GitLab tracker adapter. It preserves unrelated issue fields and rejects an invalid change set atomically.

## Acceptance criteria

- [ ] The planner agent has no direct tracker write capability.
- [ ] Each supported tracker applies only the approved priority and dependency changes.
- [ ] Existing unrelated issue fields remain unchanged.
- [ ] Invalid changes leave the tracker unchanged rather than partially updated.
