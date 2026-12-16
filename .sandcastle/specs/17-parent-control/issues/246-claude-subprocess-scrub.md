---
title: Keep Claude's sign-in out of the commands a stage runs, without CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
labels: [toddler]
blocked_by: []
parent: 17
status: closed
---

## Parent

[Parent controls](../spec.md)

## What to build

Closed without adding `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`. This issue first planned to set that flag for every Claude stage so Claude strips credentials from the commands an agent runs. The check showed the flag is not usable, and it is not needed for the sign-in.

- **The flag refuses every command.** With it set, Claude Code 2.1.336 forces its default permission mode and ignores `--dangerously-skip-permissions`. In `--print` mode nothing can approve, so every command and file edit not on a command-line allow list is refused. A lab run under the production Seatbelt profile and one in Docker both refused every command. A repository `.claude/settings.json` allow rule is not applied in a stage; only a rule on Claude's command line is.
- **Claude already keeps its own token out of commands.** With the flag off, `CLAUDE_CODE_OAUTH_TOKEN` is absent from the commands Claude runs, on Claude Code 2.1.233, 2.1.306, 2.1.336 and 2.1.347.
- **A real stage passed.** One real Claude stage ran under the production Seatbelt profile on a real sign-in, capped at 3 turns, with the command-line rule `--allowedTools "Bash(./check-246.sh)"`. The command printed `CLAUDE_CODE_OAUTH_TOKEN=absent` and a canary variable present, so the command did not see the sign-in.
- **Main already matches.** The Claude adapter sets the flag in neither login mode. `tests/providers/claude/claude-server-token.test.ts` fails if either mode sets it. A fake `claude` cannot show that real Claude keeps its token out of commands, so `tests/providers/claude/claude-command-env.test.ts` runs the installed `claude` in toddler's sandbox against a fake model server with a fake token, and fails if a command it runs sees the token; it skips where `claude` is not installed. The live smoke in [issue 329](../../22-run-on-a-linux-server/issues/329-live-smoke-in-actions-and-docker.md) checks the Docker case on a real sign-in.

## Acceptance criteria

- [x] A Claude stage's environment does not have `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, in host or server login mode.
- [x] A command run by a stage does not see the Claude sign-in in its environment: shown by the real-stage check above on a real sign-in, and by the lab on four Claude Code versions.
- [x] The check inside the Seatbelt profile is recorded in the issue with its result.
- [x] A Codex stage's environment is unchanged.
