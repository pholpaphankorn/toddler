---
title: Grill: callers ask the Forge instead of reading config, and the Tracker gets its own module
labels: [adult]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

For a person with an agent (`/grilling`), not toddler. Settle what the **Forge** answers so that Runner and Landing stop working out forge behaviour from config, and give the **Tracker** a module of its own.

Today Runner and Landing read `config.forge === "none"`, `=== "gitlab"` and `config.issues === "files"`. Runner polls with `sha: ""` and `base: ""` only to ask whether a request exists. `forge.ts` is about 1,180 lines and also holds `FilesTracker` and `closeIssueFile`, and Landing builds the files tracker's close commit.

Questions to settle: the questions the Forge answers (does it open requests, does this branch have one, what is a request called). Where the Tracker module ends and who owns closing, including the close commit. Whether `NoneForge` stays a Forge. How the fake forge in tests changes.

## Acceptance criteria

- [ ] The decisions are written into [the spec](../spec.md) under Implementation Decisions with the date, and Testing Decisions says which tests move to the new interface.
- [ ] The decisions are broken into toddler-ready issues in this spec (from `.sandcastle/templates/issue.md`, with numbers continuing from the highest), and the spec's candidate table links them.
- [ ] Any new domain term is added to `GLOSSARY.md`. If phol rejects the candidate for a reason a future review would need, it is recorded as an ADR in `docs/adr/` and the table says "rejected".
