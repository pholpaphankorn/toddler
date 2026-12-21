# Prompts in the prompts folder

## Problem Statement

Most of the text toddler sends agents sits inline in source files, in the testing, security, refactoring, planning, estimate and init code. Only part of it lives in `prompts/`. Whoever edits what an agent is told has to hunt through code, and nothing stops new inline prompts from appearing.

## Solution

Every text toddler sends an agent lives in `prompts/` as Markdown. Code only fills a prompt's placeholders and joins prompts. A `Prompt` type that only the loader can make is what every function handing text to an agent accepts, so an inline string no longer type-checks. Agents receive exactly the same text as before.

## User Stories

1. As a maintainer, I want every agent text in one folder, so that I can read and edit what agents are told without reading code.
2. As a maintainer, I want the compiler to refuse an inline string where an agent text is expected, so that prompts cannot drift back into source.
3. As an operator, I want agents to see the same text after the move, so that a run behaves as it did before.

## Implementation Decisions

- `prompts/` holds one folder per role with `instructions.md` and `rules.md`, plus `shared-<what>.md` files at the top. A round's line is a `## ` section in the role's `rules.md`.
- A loader in the infrastructure utilities reads a prompt by name, fills `{{placeholders}}` in one pass, and throws on a missing or unused value. `file#section` names one section.
- The loader also joins prompts, and wraps a project's own role instructions file and a saved note as prompts.
- Values the host checks, such as completion markers, stay in code and are passed in as placeholder values.
- `prompts/`, `skills/` and `vendor/skills/` stay at the repository root: they are content, not source, and the runtime finds them by repository-relative path.

## Testing Decisions

- A characterization render of every agent text, compared before and after the move, proves the text is unchanged.
- Contract tests pin the texts that had no test.
- Loader tests read the shipped prompt files. An architecture test fails on an unknown prompt name, an unused prompt file, or a `Prompt` made outside the loader.

## Out of Scope

- Rewording any prompt.
- Moving `prompts/`, `skills/` or `vendor/skills/` into `src/`.

## Further Notes

Built as one change, with no issues.
