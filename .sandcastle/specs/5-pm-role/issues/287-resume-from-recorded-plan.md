---
title: Resume from saved planning decisions
labels: [toddler]
blocked_by: [280, 272]
parent: 5
status: closed
---

## Parent

[Planning role](../spec.md)

## What to build

When a run resumes, the planner reads its saved plan and unfinished work, retaining approved decisions unless relevant inputs changed. Ambiguous continuation is surfaced for human judgment rather than silently discarded or marked complete.

## Acceptance criteria

- [ ] A resumed run retains its recorded approved plan when inputs are unchanged.
- [ ] Changed relevant inputs trigger a new plan before further selection.
- [ ] The planner does not mark unfinished work complete or silently discard it.
- [ ] Ambiguous continuation is surfaced without changing queue state.
