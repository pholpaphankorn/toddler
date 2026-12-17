---
title: Validate and repair issue format before selection
labels: [toddler]
blocked_by: [262, 280]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

Before selecting work, toddler checks issues against the configured tracker schema and required toddler labels. The role may propose corrections, while the host applies only schema-valid corrections that do not guess missing task intent. Missing or ambiguous intent is written as an `adult` issue that asks for the intent, and the malformed issue is blocked by it.

## Acceptance criteria

- [ ] Invalid issue shape and missing required labels are reported before selection.
- [ ] Safe format-only repairs are written by the host through the configured tracker.
- [ ] Missing or ambiguous intent is asked for in an `adult` issue that blocks the malformed one, rather than invented.
- [ ] The repair preserves unrelated issue content and fields.
