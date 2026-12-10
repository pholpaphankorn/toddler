---
title: Fake-agent overnight smoke run
labels: []
blocked_by: [156, 158, 159, 162, 163, 167, 169, 173, 174]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Add `npm run smoke:overnight`: the real CLI with real git and sandboxes against a scripted, misbehaving fake agent and a flaky local origin, run by hand on a Mac in under 5 minutes. One Node fake agent is installed as both `claude` and `codex` in a temp `bin/`. Issue-body markers pick its behaviour (`do-work`, `forget-commit`, `exit-1`, `limit-line`, `login-401`), and a misbehaving one misbehaves only on its first call. It replays short recorded streams from test fixtures. Fake usage commands for both providers. A temp `HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, never phol's real logins (production change: skip the Keychain read when `CLAUDE_CONFIG_DIR` is set). `forge: none` with the files tracker, and a bare local origin behind a `git` wrapper that fails the first fetch and the first push.

## Acceptance criteria

- [ ] The script checks: exit 0, every issue closed, origin's `main` has each commit, a run log exists
- [ ] It checks no leftover worktrees or `toddler/*` branches and phol-style uncommitted files untouched
- [ ] It checks a hung verify is killed
- [ ] It checks no caffeinate is left after the run or after its `kill -9`, and that `kill -9` + rerun and `kill -HUP` behave as specified
- [ ] The Keychain is not read when `CLAUDE_CONFIG_DIR` is set
