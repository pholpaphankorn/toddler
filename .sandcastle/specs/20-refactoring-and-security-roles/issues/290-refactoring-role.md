---
title: Add the refactoring finder role
labels: [toddler]
blocked_by: [229, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277]
parent: 20
status: closed
---

## Parent

[Refactoring and security roles](../spec.md)

## What to build

A maintainer can enable a refactoring loop that reviews architecture and maintainability without changing the checkout. It identifies hotspots from both change frequency and size, then files bounded, reversible refactoring issues with real dependency links. A design decision the role cannot settle from a quoted line is marked adult by the role, and spec 19's labelling rule decides whether it becomes an adult decision issue. Otherwise toddler decides it and records the choice, instead of speculative implementation work. The role runs after every 10 landed issues or 7 days, whichever comes first, and its findings use spec 19's host-side validation, deduplication, and issue caps.

## Acceptance criteria

- [ ] The refactoring role runs as a read-only finder stage and cannot edit project files, create branches, or commit.
- [ ] Its review considers both change frequency and change size when selecting hotspots.
- [ ] Each proposed code change is a reversible, bounded refactoring step.
- [ ] Each design decision the role cannot settle from a quoted line is marked adult and written under spec 19's labelling rule.
- [ ] Dependent refactoring issues carry accurate `blocked_by` relationships.
- [ ] The role runs when 10 issues have landed or 7 days have elapsed since its previous review.
- [ ] Findings pass the shared shape, replay, deduplication, labelling, and role-cap gates before host-side issue creation.
- [ ] Tests demonstrate the emitted issues and prove the source checkout remains unchanged.
