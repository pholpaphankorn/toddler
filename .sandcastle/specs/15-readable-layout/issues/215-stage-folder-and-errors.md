---
title: Move the stage into a stage folder with its errors
labels: [toddler]
blocked_by: [214]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `src/stage.ts` into `stage/`: the `Stage` class and its `run` and `verify` to `stage/index.ts`; `HostError`, `StageFailure`, the timeout errors and `WorktreeBroken` to `stage/errors.ts`.

## Acceptance criteria

- [ ] `src/stage.ts` no longer exists and `Stage` is unchanged in `stage/index.ts`.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
