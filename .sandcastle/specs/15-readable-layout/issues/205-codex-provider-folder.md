---
title: Move the Codex provider into a folder
labels: [toddler]
blocked_by: [204]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `src/providers/codex.ts` into `providers/codex/`: usage reading to `usage.ts`, the local login to `login.ts`, the RPC client to `rpc.ts`, and the adapter to `index.ts`. Move the `ProviderAdapter` interface and `LimitSignal` to `providers/adapter.ts` if they are not there already. Keep the import that breaks the providers cycle first, as `scripts/smoke-overnight.ts` requires.

## Acceptance criteria

- [ ] `src/providers/codex.ts` no longer exists.
- [ ] `scripts/smoke-overnight.ts` still runs its import order: the providers index loads before `claude`.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
