---
title: Move forge outage handling into runner/outage.ts
labels: [toddler]
blocked_by: [223]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move the forge outage handling into `runner/outage.ts`: forge failures and backoff (`forgeFailed`, `backingOff`, `guarded`, `forgeRead`), polling waits (`waitPolling`, `gate`), rate-limit sleep, and the offline waits (`offlineAfter`, `waitOnline`).

## Acceptance criteria

- [ ] Offline and backoff tests pass unchanged, with their files moved.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
