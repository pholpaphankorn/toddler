<!-- toddler:start -->

## Specs and issues for toddler

toddler builds this repo's issues. When you write a spec or break one into issues and the to-spec / to-tickets skill (github.com/mattpocock/skills) isn't already loaded, run `toddler skill to-spec` or `toddler skill to-tickets` and follow what it prints. Any spec, issue, ticket, plan, or planning map you write (by hand, or with any skill: to-spec, to-tickets, wayfinder, triage, or another) goes where `.sandcastle/templates/spec.md` and `.sandcastle/templates/issue.md` say, in their shape and with the labels toddler needs. These override every skill's own tracker steps and default locations, such as `.scratch/`. A planning map is a spec; its decision tickets are issues of that spec. A ticket a person, not toddler, should handle (research, a question, a decision) carries the label the issue template gives for that. If an issue isn't written that way, toddler never picks it up.

(Written by `toddler setup`; anything between these markers is replaced on the next run.)
<!-- toddler:end -->

## Code layout

- `src/` is organized by job: each folder owns one part of toddler, and a file sits in the folder whose job it serves. Only `src/main.ts`, which starts the program, sits in the `src/` root. A file that several folders use, that no folder owns and that imports no other folder sits in `utils/`. `docs/architecture.md` gives every source file one of five layer labels (Entry, Orchestration, Domain, Adapters, Infrastructure), says what it owns and what it leaves to others, and lists files by layer. Every file in a folder carries its folder's layer label, so no folder mixes layers. Add a file's row in the change that adds the file.
- Every source file starts with a `//` purpose line saying what it owns and what it leaves to other files (`src/main.ts` keeps its `#!` line first).
- Code outside a folder imports only that folder's `index.ts`. Entry files may import any layer. Orchestration files may import any layer but Entry, so Orchestration never imports Entry. Domain, Adapters and Infrastructure files never import an Entry or Orchestration file.
- Tests sit under `tests/`, in the folder for the `src/` folder they cover. The `tests/` root holds the single-file tests that have no folder of their own and the shared helpers. The map's test folders table lists them. Helpers used by many tests stay in the `tests/` root.
- `tests/arch/` checks these rules on every `npm test`. File size is a review guideline, not a rule the build enforces.
- Test repositories set their own git identity, and `npm test` gives each test a 60-second limit.
