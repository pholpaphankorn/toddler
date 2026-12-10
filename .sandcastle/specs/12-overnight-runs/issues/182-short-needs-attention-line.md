---
title: A needs-attention line is one short line
labels: [parallel-safe]
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

When an issue needs attention, the console prints one short line, not the whole attention detail. Today the line carries the full detail, which for a verify failure is up to 200 lines / 16 KB of test output, and the end-of-run `Needs attention:` list prints it all again. A run with one failed verify fills the screen and the reason is lost in it.

The line shows the issue, the reason, the first line of the detail, and where the full output is (the stage log, when there is one). For example:

`[issue #1] needs attention (stage-failed): Host-required verification failed: npm test (full output: <log path>)`

The end-of-run `Needs attention:` list uses the same short form, one line per issue.

Only what is printed changes. The detail saved in `state.json` and the note sent back to the implementer keep the full tail, as today.

## Acceptance criteria

- [ ] A verify failure that needs attention prints one console line with the issue, reason, first line of the detail and the stage log path, and none of the test output
- [ ] The end-of-run `Needs attention:` list shows one short line per issue in the same form
- [ ] An attention with no stage log (e.g. a refused publish) prints the same line without the log part
- [ ] The detail in `state.json` and the implementer's note still hold the full output tail
