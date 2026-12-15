---
title: Move the agent run into stage/agent-run.ts
labels: [toddler]
blocked_by: [216]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move the part of `Stage`'s run that builds, streams and reads the limit lines of an agent into `stage/agent-run.ts`.

## Acceptance criteria

- [ ] The agent run is in `stage/agent-run.ts`, and its limit lines still stop the provider as before.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
