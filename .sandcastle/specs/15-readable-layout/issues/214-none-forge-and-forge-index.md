---
title: Move the none forge and retire src/forge.ts
labels: [toddler]
blocked_by: [213]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `NoneForge` into `forge/none.ts`. Remove `src/forge.ts`: nothing is left in it.

## Acceptance criteria

- [ ] `src/forge.ts` no longer exists and `forge/index.ts` is the only file imported from outside `forge/`.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
