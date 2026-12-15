---
title: Split main.ts into the cli folder
labels: [toddler]
blocked_by: [208]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Keep `src/main.ts` as the entry point only. Move the command bodies into `cli/`: `init` to `cli/init.ts`, `doctor` to `cli/doctor.ts`, `setup` and the sign-in helper to `cli/setup.ts`, the sandboxed-stage and Runner wiring to `cli/run.ts`, `skill` to `cli/skill.ts`, `smoke-forge` to `cli/smoke-forge.ts`. The dispatch goes to `cli/index.ts`.

## Acceptance criteria

- [ ] `src/main.ts` holds no command body, and the three tests that run `src/main.ts` still pass.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
