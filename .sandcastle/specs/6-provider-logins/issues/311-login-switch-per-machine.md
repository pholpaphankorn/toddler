---
title: Choose host or server login per machine
labels: [toddler]
blocked_by: []
parent: 6
status: closed
---

## Parent

[Provider logins](../spec.md)

## What to build

A machine chooses where toddler gets its provider logins with one setting, `TODDLER_LOGIN`, read from the environment or from the machine settings file, with the environment winning. The values are `host` and `server`; the default is `host`. There is no auto-detection from `CI` or any other variable, and no per-project setting, so the same project config runs on a laptop and in CI. In `host` mode everything works as before: Claude from the Keychain or `~/.claude`, Codex from `~/.codex/auth.json`, and on Linux Claude from `~/.claude/.credentials.json`. In `server` mode the providers read their logins from the places the other issues of this spec define (Claude from a setup token, Codex from toddler's own home); until they land, a server-mode provider with no source is reported as not signed in.

`toddler doctor`'s first row names the mode and, per provider, where its login comes from (for example "Claude: environment token", "Codex: toddler home", "Claude: host Keychain"). It never prints a secret. An unknown value is refused at start with a message naming the accepted values.

## Acceptance criteria

- [ ] With no setting, the mode is `host` and doctor's first row says so.
- [ ] `TODDLER_LOGIN=server` in the environment selects server mode; the same value in the machine settings file does too, and the environment wins when both are set.
- [ ] A value other than `host` or `server` stops toddler at start, naming the accepted values.
- [ ] Setting `CI=true` alone does not change the mode.
- [ ] Doctor's first row names each provider's login source and never contains a token.
- [ ] Host mode behaves exactly as before on macOS, covered by the existing login tests.
- [ ] Host mode on Linux reads the Claude credentials file and `~/.codex/auth.json`, with fake home folders.
