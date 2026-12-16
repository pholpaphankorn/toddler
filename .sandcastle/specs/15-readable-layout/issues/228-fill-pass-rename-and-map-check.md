---
title: Rename fill.ts to fill-pass.ts and check the map
labels: [toddler]
blocked_by: [227]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Rename `src/fill.ts` to `src/fill-pass.ts` and update its imports. Check that `docs/architecture.md` lists every file under `src/` and every test folder, and that each file's first line is its purpose line.

## Acceptance criteria

- [ ] `src/fill.ts` no longer exists, and `docs/architecture.md` matches the tree on disk.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
