---
title: Check the bell and the terminal coming forward by hand on a Mac with Terminal and iTerm
labels: [adult]
blocked_by: [188]
parent: 14
status: open
---

## Parent

[Small wins](../spec.md)

## What to build

A person checks issue 188's bell and window step by hand on a real Mac, once in Terminal and once in iTerm. The automated tests use a fake `osascript` and a fake terminal device; this check confirms the real apps behave the same way. Each check starts with another window or tab in front of the run's. It stays with a person because a sandboxed agent cannot drive the real terminal apps or answer macOS's permission prompt.

## Acceptance criteria

- [ ] In Terminal, a run that ends rings the bell and brings its window and tab to the front.
- [ ] In Terminal, an issue newly marked as needing attention rings the bell and brings the run's window and tab to the front.
- [ ] In iTerm, the same two moments ring the bell and bring the run's window and tab to the front.
- [ ] With macOS's permission to control the terminal refused, the run carries on and the refusal is in its log.
- [ ] The result is recorded in this issue, with toddler's commit, the macOS version and the Terminal and iTerm versions.

## Result

Terminal, on a Mac in full screen, with toddler at `d58441c` (`node scripts/check-terminal-notify.ts`), macOS 27.2.1, Terminal 2.15:

- Bell: rang in the captain's run. Accepted as enough for the Terminal check.
- Window and tab forced to the front: not done in full screen. The captain accepted the bell as the result, so this is a known gap, not a fix.
- iTerm: skipped by the captain's choice (iTerm is not installed on this Mac). Not run.
- Refused Automation permission: unverified. The captain ran the driver in Terminal and saw the bell ring twice, and passed it. The captain did not find Terminal's Automation switch, so it is not confirmed that macOS refused the permission. The run's log was not reported to the crew, so it is not confirmed that the driver printed the refusal line (`not authorized (-1743)`). The tests show that line is logged and the bell still rings for a refused permission; that is a unit test, not this run.

The issue stays open for the refused-permission case: it needs the Automation switch set to refused, and the driver's log checked for the refusal line.
