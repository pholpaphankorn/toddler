---
title: Check the terminal bell and bring-forward by hand on a real Mac
labels: [adult]
blocked_by: [188]
parent: 14
status: open
---

## Parent

[Small wins](../spec.md)

## What to build

A person checks, on a real Mac, that toddler's terminal bell and bring-to-front behave as issue 188 describes. Toddler never picks this up: it needs an interactive Terminal and iTerm with Automation permission.

## Acceptance criteria

- [ ] In Terminal, with another window or tab in front, an attention issue and a run end each ring once and bring the run's window and tab forward.
- [ ] The same in iTerm.
- [ ] The bell counts and which window/tab came forward are saved to `evidence/issue-188.md`.
