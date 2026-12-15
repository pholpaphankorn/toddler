---
title: Validate and repair issue format before selection
labels: [toddler]
blocked_by: [262, 280]
parent: 5
status: open
---

## Parent

[Planning role](../spec.md)

## What to build

Before selecting work, toddler checks issues against the configured tracker schema and required toddler labels. The role may propose corrections, while the host applies only schema-valid corrections that do not guess missing task intent.

## Acceptance criteria

- [ ] Invalid issue shape and missing required labels are reported before selection.
- [ ] Safe format-only repairs are written by the host through the configured tracker.
- [ ] Missing or ambiguous intent is surfaced rather than invented.
- [ ] The repair preserves unrelated issue content and fields.
