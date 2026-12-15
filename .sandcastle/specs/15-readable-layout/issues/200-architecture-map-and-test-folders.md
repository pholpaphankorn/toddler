---
title: Architecture map and test discovery in folders
labels: [toddler]
blocked_by: [187, 188, 189, 190, 191, 192]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Add `docs/architecture.md` with one row for every file under `src/` as it is today: what it owns, what it leaves to others, and its layer. Change the test script so it finds test files in nested folders, with the pattern quoted so the shell does not expand it. No source file moves in this issue.

## Acceptance criteria

- [ ] `docs/architecture.md` exists and lists every file under `src/`.
- [ ] `npm test` finds a test placed in a nested folder under `tests/`, and still runs every existing test.
- [ ] No source or test file moves or changes in this issue, apart from the test script and the new map.
- [ ] `npm run typecheck` and `npm run format:check` are green.
