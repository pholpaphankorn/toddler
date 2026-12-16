---
title: Move the runner into a folder with disk, prompts and logins
labels: [toddler]
blocked_by: [222]
parent: 15
status: closed
---
## Parent

[Readable layout](../spec.md)

## What to build

Move `src/runner.ts` into `runner/`: the Runner class, its run loop, fill pass and sleep stay in `runner/index.ts`. Move the disk checks (`diskFailure`, `recoverDisk`, `waitForLockDisk`, `waitForDisk`) to `runner/disk.ts`, the prompts and context (`prompt`, `skillInstructions`, `context`, `mergeFixNote`) to `runner/prompts.ts`, and the provider login renewal (`renew`, `failed`) to `runner/logins.ts`. Each helper gets an object holding only the state it uses, not the whole Runner.

## Acceptance criteria

- [ ] `src/runner.ts` no longer exists, and none of the moved helpers receives the whole Runner.
- [ ] The moved code is unchanged apart from its import paths and the one-line purpose comment at the top of each file. `git diff -M` shows the move.
- [ ] Each new file's first line says what it owns and what it leaves to other files.
- [ ] Tests for the moved modules move beside them under `tests/<folder>/`, and their imports follow the move. Imports in `scripts/` follow it too.
- [ ] `docs/architecture.md` lists each new file with its purpose and layer.
- [ ] `npm test`, `npm run typecheck` and `npm run format:check` are green.
- [ ] The pull request story lists the old and new paths.
