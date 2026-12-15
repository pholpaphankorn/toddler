---
title: Split config.ts into a config folder
labels: [toddler]
blocked_by: [202]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `src/config.ts` into a `config/` folder: the public types, `loadConfig`, `configPath` and `modelsForProvider` go to `config/index.ts`; the defaults and effort table to `config/defaults.ts`; the refusals for config values to `config/validate.ts`.

## Acceptance criteria

- [ ] `src/config.ts` no longer exists; the refusals of invalid config still come from `loadConfig`.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
