---
title: Move the stage's sandbox work into stage/sandbox.ts
labels: [toddler]
blocked_by: [215]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move the sandbox work of `Stage` into `stage/sandbox.ts`: creating and tearing down the sandbox, running commands in it, removing its worktree, and abandoning an unfinished stage. The class calls these through an object holding only what they use.

## Acceptance criteria

- [ ] The sandbox helpers are in `stage/sandbox.ts`, and none of them receives the whole `Stage`.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
