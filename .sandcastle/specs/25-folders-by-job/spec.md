# Folders by job

## Problem Statement

The architecture map and AGENTS.md say `src/` is split into five layers (Entry, Orchestration, Domain, Adapters, Infrastructure), but the folder tree does not show them. A reader opening `src/` sees about 25 loose files beside 20 feature folders, and cannot tell from the tree which files belong together or which layer a file is in. The layer names exist only in the map's Layer column.

The layers cannot become parent folders without breaking the feature folders. Six of the twenty feature folders hold files from two or more layers, and splitting them would move 175 of 176 source files and about 1,300 import paths. Spec 15's approved tree, which groups folders by job, stays the right shape.

## Solution

Keep the folders grouped by job, and make the `src/` root hold only the program's start. Each loose root file moves into the folder that owns its job. Files that several folders use, that no folder owns and that import no other folder move into a new `utils/` folder behind one front door. Layers remain labels in the architecture map, which now lists files ordered by layer, then by path. AGENTS.md says so.

Behaviour does not change: no command, flag, log line, exit code, default, saved state name or exported name changes.

## User Stories

1. As a contributor opening `src/`, I want the root to hold only `main.ts`, so that I can see at a glance that every other file sits in a folder for its job.
2. As a contributor looking for a loose file's home, I want `scheduler/`, `jobs/`, `runner/`, `sandbox/` and the other folders to hold the files that serve them, so that I can find code by what it does.
3. As a contributor reading the architecture map, I want its rows ordered by layer and labelled with each file's layer, so that the five layers are visible without being folders.
4. As a contributor using a shared file, I want to reach it through `utils/index.ts`, so that the import rule holds for shared files as it does for every folder.
5. As a maintainer, I want the skills folders still found when toddler runs from its own source, so that a bundled skill keeps working after `skills.ts` moves.

## Implementation Decisions

- The `src/` root keeps only `main.ts`, the program's start.
- The seventeen loose files that have an owning folder move into it, as the prototype below shows. Each moved file keeps its contents, apart from import paths and purpose lines that name a moved file.
- Two new folders hold a split job: `scheduler/` (the clock and reservations in `index.ts`, the fill pass in `fill-pass.ts`) and `jobs/` (job and state records in `index.ts`, the saved plan shape in `plan-record.ts`).
- `utils/` is a new folder for the seven shared files: `machine.ts`, `process.ts`, `host-error.ts`, `logtail.ts`, `skills.ts`, `worktree-race.ts` and `usage.ts`. Its `index.ts` re-exports all seven, and it has its own row in the architecture map. A file joins `utils/` only when it imports no other toddler folder.
- Outside code reaches a moved file through its folder's `index.ts`, which re-exports it with `export *`. A file inside its own folder imports its sibling directly. No file or re-export remains at an old path.
- `skills.ts` finds `skills/` and `vendor/skills/` by a run-time URL. Those URLs move up one folder, because the file moves down one.
- The architecture map's rows are ordered by layer, then by path. Its intro says folders are grouped by job and layers are labels, and that the bottom three layers may use one another.
- AGENTS.md's Code layout line says `src/` is organized by job, that only `main.ts` sits in its root, and that a file several folders use, that no folder owns and that imports no other folder sits in `utils/`.
- Decision recorded: the captain chose folders by job over five layer parent folders, root files moving to their owners, and a `utils/` folder for the seven shared files (only `main.ts` left in `src/`). This changes spec 15's approved tree for the five root files it listed, which now sit in folders, and for the seven shared files, which now sit in `utils/`. Spec 24's layer labels are kept as labels.

Prototype of the move table (source paths under `src/`, new path after the arrow):

```text
sandbox.ts              -> sandbox/choose.ts
proxy.ts, leftovers.ts  -> sandbox/
outcome.ts              -> runner/outcome.ts      (summary.ts, night-summary.ts likewise)
session-cap.ts          -> stage/session-cap.ts   (memory-gate.ts likewise)
scheduler.ts            -> scheduler/index.ts     (fill-pass.ts -> scheduler/fill-pass.ts)
jobs.ts                 -> jobs/index.ts          (plan-record.ts -> jobs/plan-record.ts)
plan.ts                 -> cli/plan-preview.ts
terminal-notify.ts      -> cli/terminal-notify.ts
stream-quota.ts         -> quota/stream-quota.ts
loops.ts                -> config/loops.ts
gitauth.ts              -> forge/gitauth.ts
machine.ts, process.ts, host-error.ts, logtail.ts,
skills.ts, worktree-race.ts, usage.ts -> utils/
main.ts                 stays in src/
```

## Testing Decisions

- No new tests. Existing checks cover each part of the change: the type check reaches every source file, so a stale import fails it; the full test suite covers the string paths that tests read from disk; the architecture tests check the map's rows, the layer direction, the index-only import rule and test folder placement; the module-load test loads each source file on its own, which covers load order; and `smoke:overnight` runs the real CLI against a fake agent.
- The skills tests cover the two run-time skill folders. They failed when the URLs were left unchanged, so they guard the one runtime path that moved.
- Moved modules' tests move with them: into the folder's test folder, or `tests/utils/` for the shared files. Tests import moved files through the folder's `index.ts`.
- Prior art: the architecture tests in `tests/arch/`.

## Out of Scope

- Layer parent folders, and splitting the feature folders that mix layers.
- Breaking the import cycles that exist inside `tracker/`, `planning/`, `landing/` and between `providers/` and `sandbox/`.
- The README's stale path, filed separately.
- Changing any test's expectations or any behaviour.

## Further Notes

This spec has no issue files. toddler picks nothing up from it: Infinitary's crew builds it as one change, one pull request, because every move edits the same folder front files, the map and AGENTS.md.
