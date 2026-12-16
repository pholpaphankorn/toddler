---
name: bug-report
description: The fields every bug finding follows. Use when writing up a problem found while testing.
---

# Bug report

Every finding has all of these fields, each non-empty.

## Fields

- **title**: one line naming the problem.
- **steps**: numbered steps from a clean checkout that reproduce it.
- **expected**: what should happen, citing a source: a path and the quoted line it rests on, or "none exists".
- **actual**: what happens instead.
- **environment**: the commit, runtime and platform.
- **evidence**: the output that shows it, at most 40 lines.
- **fingerprint**: role, rule or charter, file and symbol.

A bug's first acceptance criterion reads: a test reproduces this and fails on the base branch, then passes.
