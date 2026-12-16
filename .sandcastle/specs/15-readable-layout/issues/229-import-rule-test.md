---
title: Add a test that outside code imports only each folder's index
labels: [toddler]
blocked_by: [228]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Add a test that fails when code outside a folder imports a file other than that folder's `index.ts`. Its fixture is the real `src/` tree, and it has a fixture that breaks the rule, to show it can fail. This is the one test that reads source imports, because the rule is about imports.

## Acceptance criteria

- [ ] The test passes on the real `src/` tree.
- [ ] The test fails on a fixture where outside code imports a folder's internal file.
- [ ] `docs/architecture.md` states the rule.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
