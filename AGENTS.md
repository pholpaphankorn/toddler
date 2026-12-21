<!-- toddler:start -->

## Specs and issues for toddler

toddler builds this repo's issues. When you write a spec or break one into issues and the to-spec / to-tickets skill (github.com/mattpocock/skills) isn't already loaded, run `toddler skill to-spec` or `toddler skill to-tickets` and follow what it prints. Any spec, issue, ticket, plan, or planning map you write (by hand, or with any skill: to-spec, to-tickets, wayfinder, triage, or another) goes where `.sandcastle/templates/spec.md` and `.sandcastle/templates/issue.md` say, in their shape and with the labels toddler needs. These override every skill's own tracker steps and default locations, such as `.scratch/`. A planning map is a spec; its decision tickets are issues of that spec. A ticket a person, not toddler, should handle (research, a question, a decision) carries the label the issue template gives for that. If an issue isn't written that way, toddler never picks it up.

(Written by `toddler setup`; anything between these markers is replaced on the next run.)
<!-- toddler:end -->

## Code layout

- `src/` holds `main.ts`, which starts the program, and five layer folders: `entry/`, `orchestration/`, `domain/`, `adapters/` and `infrastructure/`. A layer folder holds only job folders. A job folder owns one part of toddler, a file sits in the job folder whose job it serves, and every file in it belongs to its layer. A file that several job folders use, that none owns and that imports no other folder sits in `infrastructure/utils/`. `docs/architecture.md` lists every source file with its layer, what it owns and what it leaves to others, ordered by layer. Add a file's row in the change that adds the file.
- Every source file starts with a `//` purpose line saying what it owns and what it leaves to other files (`src/main.ts` keeps its `#!` line first).
- Code outside a job folder imports only that folder's `index.ts`. Entry files may import any layer, and Orchestration files any layer but Entry. Domain, Adapters and Infrastructure files may use one another but never import an Entry or Orchestration file.
- Tests sit under `tests/` in the same layer and job folder as the code they cover, such as `tests/domain/timing/`. The `tests/` root holds the single-file tests that have no folder of their own and the shared helpers. The map's test folders table lists them. Helpers used by many tests stay in the `tests/` root.
- Text toddler sends an agent lives in `prompts/` as Markdown, never inline in source: code fills a prompt's `{{placeholders}}` and joins prompts, and every function that hands text to an agent takes a `Prompt`, which only `src/infrastructure/utils/prompts.ts` makes.
- `tests/arch/` checks these rules on every `npm test`. File size is a review guideline, not a rule the build enforces.
- Test repositories set their own git identity, and `npm test` gives each test a 60-second limit.
