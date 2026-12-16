---
title: Run the project's live-run command on landed code for the testing role
labels: [toddler, parallel-safe]
blocked_by: [267]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

Config takes a `liveTest` command, which runs the real app outside the sandbox. The host runs it on landed, reviewed code only, because the command creates sandboxes of its own. Its output tail goes to the testing session. For toddler, the command is the existing overnight smoke script, which uses fake agents and no model quota. A command that fails files one finding through the gate and does not stop the run.

## Acceptance criteria

- [ ] `liveTest` is read from config and, when unset, the testing role runs without it.
- [ ] The command runs on the landed base only, never on an issue branch.
- [ ] Its output tail reaches the testing session.
- [ ] A failing command produces one finding, and the run goes on.
- [ ] Tests use a fake live-run command and read back its tail and the finding.
