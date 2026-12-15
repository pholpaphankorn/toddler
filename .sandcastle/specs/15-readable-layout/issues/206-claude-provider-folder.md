---
title: Move the Claude provider into a folder
labels: [toddler]
blocked_by: [205]
parent: 15
status: open
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `src/providers/claude.ts` into `providers/claude/` with the same split as Codex: usage, login and adapter in `index.ts`.

## Acceptance criteria

- [ ] `src/providers/claude.ts` no longer exists.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M40% --summary` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
