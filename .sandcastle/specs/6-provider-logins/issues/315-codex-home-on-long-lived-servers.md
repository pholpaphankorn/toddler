---
title: Codex home on long-lived servers
labels: [toddler]
blocked_by: [311, 314]
parent: 6
status: open
---

## Parent

[Provider logins](../spec.md)

## What to build

In server mode (the `TODDLER_LOGIN` setting of [issue 311](311-login-switch-per-machine.md)), Codex uses a login toddler owns: `$TODDLER_HOME/codex` as `CODEX_HOME`, in Codex's file store (folder `0700`, file `0600`), one per machine and shared across projects. It is seeded once from the file named by `CODEX_AUTH_JSON_FILE`, only when the home has no login. `toddler login codex` runs `codex login --device-auth` against that home, so a headless host signs in with a code. `toddler logout codex` deletes the login and revokes it provider-side where possible, saying which it did. With no persistent `TODDLER_HOME` (hosted CI), Codex stops for the run with a plain reason, and Claude carries on; hosted CI runs Claude only. No API key mode exists.

Doctor shows the Codex source ("toddler home") and whether the home persists.

## Acceptance criteria

- [ ] In server mode, Codex quota reads and stages use the toddler `CODEX_HOME`, never `~/.codex`.
- [ ] In server mode, the `auth.json` a sandbox gets holds no refresh token (the access-token-only handoff of [issue 314](314-codex-sandboxes-get-an-access-token-only.md)), and renewal runs against the toddler `CODEX_HOME`.
- [ ] The home folder and file are created with `0700` and `0600`.
- [ ] Seeding from `CODEX_AUTH_JSON_FILE` happens only when the home has no login, and never overwrites one.
- [ ] `toddler login codex` runs the device-auth sign-in with a fake `codex`, with output that shows the code and never a token.
- [ ] `toddler logout codex` removes the login and reports whether provider-side revocation succeeded.
- [ ] With no persistent home, Codex stops for the run with a reason naming `TODDLER_HOME`, and Claude is unaffected.
- [ ] The seed file's contents never appear on a command line or in logs.
