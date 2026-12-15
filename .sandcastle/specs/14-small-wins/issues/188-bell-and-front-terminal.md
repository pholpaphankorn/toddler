---
title: Run end and attention ring the terminal bell and bring the terminal forward on macOS
labels: [toddler, parallel-safe]
blocked_by: []
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build

When a run ends, and when an issue is newly marked as needing attention, toddler rings the terminal bell. On macOS, with Terminal or iTerm, it also brings that terminal's window and tab to the front. Other terminal apps get the bell only. If any step cannot be done, toddler writes the reason to the run log and carries on.

The check by hand on a real Mac is issue 310, for a person. Review this issue on its code and tests.

## Acceptance criteria

- [ ] When a run ends, the terminal it runs in rings once.
- [ ] When an issue is newly marked as needing attention, the terminal rings once for it.
- [ ] On macOS with Terminal, the run's window and tab are brought to the front at the same moments.
- [ ] On macOS with iTerm, the same happens.
- [ ] With another terminal app, only the bell rings.
- [ ] When macOS refuses permission to control the terminal, the run carries on and the refusal is in its log.
- [ ] A run with no terminal attached, such as under `nohup`, writes no bell and does not fail.
- [ ] Tests use a fake `osascript` and a fake terminal device for the Terminal, iTerm, missing-app, closed-tab and refused-permission cases.
