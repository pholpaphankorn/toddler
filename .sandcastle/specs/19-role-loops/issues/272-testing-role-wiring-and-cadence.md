---
title: Wire the testing loop into the run with its cadence and models
labels: [toddler]
blocked_by: [265, 270, 271]
parent: 19
status: open
---

## Parent

[Role loops](../spec.md)

## What to build

The testing loop becomes a loop of the run. Its config entry takes the review role's models and efforts, and its skills from the list in the skills issue. It runs a session when a spec's last issue lands, and one baseline session each night. At most one testing session runs at a time, and it takes a slot only under the finder stage's rules. Its findings pass the gate, the labelling rule and the caps before they are written.

## Acceptance criteria

- [ ] An undecided finding in an askBefore class is written as an adult decision issue with a blocked toddler follow-up.
- [ ] With the testing loop enabled, a spec's last issue landing starts a testing session.
- [ ] One baseline testing session runs each night when the loop is enabled.
- [ ] Two testing sessions never run at once.
- [ ] The testing role uses the review role's models and efforts.
- [ ] Tests run a fake night with a fixed clock and read back the sessions started and the issues written.
