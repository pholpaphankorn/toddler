---
title: Move host merge and merge fix rounds into landing
labels: [toddler]
blocked_by: [220]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move the host merge (the base, ancestry, the chain proof, the merge and its verify) to `landing/host-merge.ts`. Move the merge fix round (`mergeFix` and `MergeFixNeeded`) to `landing/merge-fix.ts`.

## Acceptance criteria

- [ ] The host merge and merge fix rounds are in their own files, and the merge fix cap is unchanged.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
