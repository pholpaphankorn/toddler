---
title: Split policy.ts into issues, review and rankers
labels: [toddler]
blocked_by: [200]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Split `src/policy.ts` by responsibility: issue type, labels and readiness go to `issues/index.ts`; the review verdict goes to `review/verdict.ts`; ranker loading and the built-in rankers go to `rankers/index.ts`. Remove `policy.ts`.

## Acceptance criteria

- [ ] `src/policy.ts` no longer exists; its contents are in `issues/`, `review/` and `rankers/`.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
