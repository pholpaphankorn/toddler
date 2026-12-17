---
title: Give the testing role its prompt, charter order and smoke-first start
labels: [toddler]
blocked_by: [267, 269]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

The testing role's prompt. Each session starts by running the test suite on the base branch. If the base is red, the role files one issue about the red base and stops. Otherwise it picks one charter, in this order: a spec whose last issue landed since the last session; failing or flaky tests on the base; the least-covered module; a risk from the product factors of the heuristic test strategy model; and a docs walkthrough. Every bug issue's first acceptance criterion reads: a test reproduces this and fails on the base branch, then passes. Each finding quotes the exact base line its expected behaviour rests on, or says none exists. The role marks a finding adult when a person must do it, and gives the question, options and recommendation of a decision it cannot settle from a quoted line. The role writes no code, creates no branch and commits nothing.

## Acceptance criteria

- [ ] A session runs the test suite on the base branch before it picks a charter.
- [ ] Each finding quotes the base line its expected behaviour rests on, or says none exists.
- [ ] A red base produces one issue about the red base and no other finding.
- [ ] A charter for a spec that landed since the last session is picked before any other charter.
- [ ] Each finding's first acceptance criterion is the reproduce-then-pass sentence.
- [ ] A fake testing session edits a file and the base branch is unchanged afterwards.
- [ ] Tests run a fake testing session against a fixture repository and read back the charter it chose and the issues it wrote.
