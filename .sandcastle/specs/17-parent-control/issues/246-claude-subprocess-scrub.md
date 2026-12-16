---
title: Strip credentials from Claude's subprocesses inside the sandbox
labels: [toddler, on-hold]
blocked_by: [240]
parent: 17
status: open
---

## Parent

[Parent control](../spec.md)

## What to build

Claude's sign-in is in the environment, and the commands an agent runs inherit it. Set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` for every Claude stage, so Claude strips credentials from those commands. The setting is first checked inside the Seatbelt profile, where it is untested today; the issue lands only if the check passes.

## Acceptance criteria

- [ ] A Claude stage's environment has `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`.
- [ ] A command run by a stage does not see the Claude sign-in in its environment.
- [ ] The check inside the Seatbelt profile is recorded in the issue with its result.
- [ ] A Codex stage's environment is unchanged.
