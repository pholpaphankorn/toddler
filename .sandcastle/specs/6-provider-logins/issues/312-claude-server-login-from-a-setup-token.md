---
title: Claude server login from a setup token
labels: [toddler]
blocked_by: [311]
parent: 6
status: closed
---

## Parent

[Provider logins](../spec.md)

## What to build

In server mode (the `TODDLER_LOGIN` setting of [issue 311](311-login-switch-per-machine.md); this issue reads the same setting), toddler uses a Claude setup token the operator supplies: from `CLAUDE_CODE_OAUTH_TOKEN`, or from the file named by `CLAUDE_CODE_OAUTH_TOKEN_FILE` (the file wins when both are set, and must not be readable by other users). toddler never stores, renews or writes the token anywhere of its own, and no toddler flag accepts it. It hands the token to each Claude sandbox through the path built in PR #105: the setup command's stdin into a private `0600` file in the sandbox home, read into the agent's environment inside the sandbox and the file deleted, never a command line.

This issue makes that path the written rule for every secret: a secret reaches a sandbox only through the setup command's stdin into a private `0600` file, never a command line, an environment export, a toddler flag, a git remote URL or `.git/config`. The test for it is part of this issue.

In server mode toddler sets Claude Code's `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` (present in Claude Code 2.1.336) for every Claude stage, so commands the agent runs do not inherit the token. The Claude process itself still holds the token, and a setup token has no documented revoke command; the README (issue 328) says so.

Doctor shows the Claude login as "environment token" with no value, and says the token cannot read quota until a stage has run ([issue 313](313-claude-quota-from-stage-streams.md)). A missing or empty token in server mode stops Claude for the run with a plain reason naming both variables.

## Acceptance criteria

- [ ] With only `CLAUDE_CODE_OAUTH_TOKEN` set in server mode, a Claude stage runs and the agent sees the token in its own environment.
- [ ] With `CLAUDE_CODE_OAUTH_TOKEN_FILE` set, the token is read from that file; a file readable by group or others is refused with a message naming the file.
- [ ] Test: with a distinctive fake token, no argument of any command toddler starts for the sandbox, and no line of the process listing taken while the stage runs, contains the token. The test runs under Seatbelt, and under Bubblewrap once [issue 321](../../22-run-on-a-linux-server/issues/321-bubblewrap-sandbox.md) lands, which owns adding the Bubblewrap case.
- [ ] Test: the token reaches the sandbox only as stdin of the setup command and as a `0600` file that is gone after the agent starts; it is absent from every toddler flag, from the sandbox's exported environment before that file is read, from any git remote URL and from `.git/config`.
- [ ] Test, run once with the fake token also declared in the project's `.sandcastle/.env` (Sandcastle copies every key declared there into each sandbox's environment, and on Bubblewrap into bwrap's command line): the token still never appears in a command line or the early environment.
- [ ] `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN_FILE` are added to the list of variables toddler blanks in every sandbox environment.
- [ ] The token never appears in toddler's own logs, the run summary or doctor output.
- [ ] Test: with a fake `claude`, a server-mode Claude stage's environment has `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, and a host-mode stage does not. A fake cannot show that Claude Code's scrub works inside Seatbelt or Bubblewrap; the live smoke ([issue 329](../../22-run-on-a-linux-server/issues/329-live-smoke-in-actions-and-docker.md)) checks that with the real `claude`.
- [ ] A missing token stops Claude for the run with a reason naming `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN_FILE`; Codex and the rest of the run carry on.
- [ ] toddler does not try to renew the token, and nothing in host mode changes.
