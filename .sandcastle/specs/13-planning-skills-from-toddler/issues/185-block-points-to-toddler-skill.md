---
title: The toddler block points planning agents to toddler skill
labels: [toddler]
blocked_by: [184]
parent: 13
status: closed
---
## Parent

[Planning skills from toddler](../spec.md)

## What to build

The block that `toddler setup` writes into AGENTS.md / CLAUDE.md gains one sentence, right after its first sentence and before "These override…":

"When you write a spec or break one into issues and the to-spec / to-tickets skill (github.com/mattpocock/skills) isn't already loaded, run `toddler skill to-spec` or `toddler skill to-tickets` and follow what it prints."

The rest of the block stays as it is, including wayfinder and triage in its "any skill" list. Running `toddler setup` in this repo afterwards refreshes this repo's own AGENTS.md block.

## Acceptance criteria

- [ ] `toddler setup` writes the block with that sentence, placed before "These override every skill's own tracker steps…".
- [ ] A kit test checks the sentence and the repo URL are in the written block.
- [ ] This repo's AGENTS.md block matches what `setup` now writes.
