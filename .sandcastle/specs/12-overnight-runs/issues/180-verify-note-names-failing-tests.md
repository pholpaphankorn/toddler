---
title: A verify failure note names the failing tests
labels: [parallel-safe]
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

When verify fails, the note sent to the implementer (and to a merge fix round), and the attention detail saved in `state.json`, show which tests failed. Today the note keeps the last 200 lines. `node --test` prints `not ok` where a test fails, not at the end, so in a long run the note holds only the summary (`# fail 1`). That is what happened to #173: 3,243 lines were cut, and the one failure, which shows only under full-suite load, was never named, so the agent had nothing to fix.

The failure blocks (each `not ok` line and the YAML block under it) come first, then the usual tail, all within the existing size limit. If the failure blocks alone are over the limit, the first ones are kept and a line says how many more were cut. Output with no `not ok` lines gives the same note as today. Secrets are still redacted.

## Acceptance criteria

- [ ] Output with a `not ok` block followed by thousands of passing lines gives a note that holds that block, its error and location, and the final summary
- [ ] Many failures: the note stays within the size limit, keeps the first blocks and says how many were cut
- [ ] Output with no `not ok` lines gives the same note as today
- [ ] Runner scenario: a verify failing early in a long run goes back to the implementer with the failing test's name in the note
