---
title: Add the exploratory-testing and bug-report skills to the testing role
labels: [toddler, parallel-safe]
blocked_by: [229]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

Two new skills, written by toddler, join the skills the implement role already bundles for diagnosing bugs and test-driven work. Exploratory testing holds the charter template (explore a target with some resources to discover some information) and the session debrief. Bug report holds the field list every finding follows: title, steps from a clean checkout, expected citing a source, actual, environment, evidence and fingerprint. The testing role's skill list names both, and config checks that every listed skill is known.

## Acceptance criteria

- [ ] The testing role's skill list names the two new skills and the two bundled ones.
- [ ] Config rejects a testing skill name that is not known, and names the bad name in the error.
- [ ] The bug-report skill lists every field the shape check requires, and the test reads the field list back from the skill.
- [ ] The exploratory-testing skill gives the charter template with its three parts.
- [ ] Existing roles' skill lists are unchanged.
