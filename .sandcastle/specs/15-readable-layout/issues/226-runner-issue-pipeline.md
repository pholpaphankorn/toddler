---
title: Move one issue's pipeline into runner/issue.ts
labels: [toddler]
blocked_by: [225]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `workOnce`, the per-issue pipeline through its stages and landing, and `failStage` into `runner/issue.ts`.

## Acceptance criteria

- [ ] `runner/issue.ts` holds the per-issue pipeline, and its tests pass unchanged.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
