---
title: Move the forge interface and shared helpers into a forge folder
labels: [toddler]
blocked_by: [210]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Start `forge/`. Move the `Forge` interface, the delivery types and `connect()` to `forge/index.ts`. Move the error handling to `forge/errors.ts`, the base fetch and its lock to `forge/fetch.ts`, the push-remote check to `forge/push-remote.ts`, and `deliverRequest` to `forge/request.ts`. The three forge classes stay in `src/forge.ts` until issues 212 to 214 move them.

## Acceptance criteria

- [ ] The forge classes are unchanged in `src/forge.ts`, and `forge/index.ts` is the only file imported from outside the folder.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
