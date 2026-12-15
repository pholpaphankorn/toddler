---
title: Move the after-agent checks into stage/checks.ts
labels: [toddler]
blocked_by: [217]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move the checks made after an agent finishes into `stage/checks.ts`: the dirty tree, reviewer commits, merge fix ancestry and the octopus-merge check.

## Acceptance criteria

- [ ] The checks are in `stage/checks.ts`, and the reviewer's rejected commits are still rejected.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
