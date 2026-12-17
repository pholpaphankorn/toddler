---
title: Define the security role privacy charter
labels: [toddler]
blocked_by: [291]
parent: 20
status: closed
---

## Parent

[Refactoring and security roles](../spec.md)

## What to build

A maintainer can read a privacy charter used by the security role's threat model. It names what personal data toddler stores or sends to model providers, how long it is retained, and whether it leaves the Mac. The charter explicitly covers issue text, logs, timing history, and Claude/Codex session timestamps. It also marks unpublished vulnerability details as excluded from model input unless the charter explicitly allows that use and a person has approved it.

## Acceptance criteria

- [ ] The charter identifies issue text, logs, timing history, and Claude/Codex session timestamps as separate data classes.
- [ ] For each class, the charter records its source, storage behavior, retention period, purpose, and whether it is sent to model providers or otherwise leaves the Mac.
- [ ] The security role's threat-model review checks actual data flows against the charter and reports discrepancies without exposing sensitive values.
- [ ] Unpublished vulnerability details are excluded from model input unless the charter explicitly permits them and a person has approved that use.
- [ ] Tests verify that data classes lacking an approved disclosure rule are not sent to model providers.
