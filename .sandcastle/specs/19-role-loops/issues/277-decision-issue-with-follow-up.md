---
title: Write an undecided askBefore finding as an adult decision issue with a blocked toddler follow-up
labels: [toddler]
blocked_by: [276, 265]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

An undecided finding in an askBefore class, or on an `askPaths` path, is written as an `adult` decision issue. It carries its question, its two or more options and a recommendation, and the `found-by-<role>` label. It is written together with a `toddler` follow-up that builds the option the person records under Decision. The follow-up is blocked by the decision issue: through `blocked_by` on the files tracker, and on GitHub or GitLab the way spec 3 already blocks an issue. The decision issue and its follow-up are held together by the adult cap in spec 19. When a person closes the decision as won't fix, its follow-up closes too. A closed decision's Decision section then counts as a quoted line for later findings, which step 2 of the labelling rule checks.

## Acceptance criteria

- [ ] An undecided askBefore finding writes one `adult` decision issue with its question, options and recommendation.
- [ ] The follow-up is a `toddler` issue blocked by the decision issue, and toddler does not pick it up while the decision is open.
- [ ] Closing the decision as won't fix closes the follow-up.
- [ ] A later finding quoting a closed decision's Decision section is labelled `toddler`.
- [ ] A decision held by the adult cap holds its follow-up too.
- [ ] Tests read the decision issue and its follow-up back from a fixture files tracker and from a fake GitHub response.
