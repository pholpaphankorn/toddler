---
title: Codex sandboxes get an access token only
labels: [toddler, parallel-safe]
blocked_by: []
parent: 6
status: open
---

## Parent

[Provider logins](../spec.md)

## What to build

Codex rotates its refresh token on each refresh, and reuse is fatal, so only one holder may ever refresh. Today toddler copies the whole token set, refresh token included, into each sandbox, which can break the host login. In both modes a Codex sandbox now receives an `auth.json` with the access token and no refresh token, written through the setup command's stdin into a private `0600` file like every secret. Before a stage, toddler renews through the Codex app-server when the access token has less than the stage timeout left, under the machine lock so two runs never refresh at once, and writes the renewal back to its own copy. If renewal fails, Codex stops for the run with the reason (renew once, then stop, as today).

## Acceptance criteria

- [ ] The `auth.json` a sandbox gets holds no refresh token, in host mode and in server mode.
- [ ] The file reaches the sandbox only through the setup command's stdin into a `0600` file; no command line holds any part of it.
- [ ] With an access token that expires before the stage timeout, toddler renews before the stage; with enough time left it does not.
- [ ] Two runs that need a renewal at once cause one refresh, with a counting fake app-server.
- [ ] A failed renewal stops Codex for the run with a stated reason and leaves Claude and the rest of the run working.
- [ ] The host `~/.codex/auth.json` is never written by toddler.
