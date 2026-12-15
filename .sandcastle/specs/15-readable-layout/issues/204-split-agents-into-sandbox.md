---
title: Move agents.ts into a sandbox folder
labels: [toddler]
blocked_by: [203]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `src/agents.ts` into a `sandbox/` folder: the private-home agent, the stop signal and `stopAgent` go to `sandbox/agent.ts`; the sandbox sweep and `stripSignalListeners` go to `sandbox/sweep.ts`.

## Acceptance criteria

- [ ] `src/agents.ts` no longer exists.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
