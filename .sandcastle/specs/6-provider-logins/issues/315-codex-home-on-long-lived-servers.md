---
title: Codex home on long-lived servers
labels: [toddler]
blocked_by: [311, 314]
parent: 6
status: closed
---

## Parent

[Provider logins](../spec.md)

## What to build

In server mode (the `TODDLER_LOGIN` setting of [issue 311](311-login-switch-per-machine.md)), Codex uses a login toddler owns: `$TODDLER_HOME/codex` as `CODEX_HOME`, in Codex's file store (folder `0700`, file `0600`), one per machine and shared across projects. It is seeded once from the file named by `CODEX_AUTH_JSON_FILE`, only when the home has no login. `toddler login codex` runs `codex login --device-auth` against that home, so a headless host signs in with a code. `toddler logout codex` deletes the login and revokes it provider-side where possible, saying which it did. toddler cannot observe whether `TODDLER_HOME` persists (a hosted runner or a container with no volume looks like a long-lived host), so it states only what it knows. With no login in the home and no seed file, Codex stops for the run with a plain reason naming `toddler login codex` and `CODEX_AUTH_JSON_FILE`, and Claude carries on. A seed is refused when GitHub reports a hosted runner (`RUNNER_ENVIRONMENT=github-hosted`), because a seed on a runner that starts fresh is reused every run and repeats the round-trip that breaks: the first refresh rotates its refresh token. Hosted CI runs Claude only. No API key mode exists. The README (issue 328) says never to give a seed to a runner that starts fresh; GitLab and other ephemeral hosts have no automatic guard.

Doctor shows the Codex source ("toddler home") and whether the home holds a login. It makes no claim that the home persists.

## Acceptance criteria

- [ ] In server mode, Codex quota reads and stages use the toddler `CODEX_HOME`, never `~/.codex`.
- [ ] In server mode, the `auth.json` a sandbox gets holds no refresh token (the access-token-only handoff of [issue 314](314-codex-sandboxes-get-an-access-token-only.md)), and renewal runs against the toddler `CODEX_HOME`.
- [ ] The home folder and file are created with `0700` and `0600`.
- [ ] Seeding from `CODEX_AUTH_JSON_FILE` happens only when the home has no login, and never overwrites one.
- [ ] `toddler login codex` runs the device-auth sign-in with a fake `codex`, with output that shows the code and never a token.
- [ ] `toddler logout codex` removes the login and reports whether provider-side revocation succeeded.
- [ ] With no login in the home and no seed file, Codex stops for the run with a reason naming `toddler login codex` and `CODEX_AUTH_JSON_FILE`, and Claude is unaffected.
- [ ] With `RUNNER_ENVIRONMENT=github-hosted` and a seed file set, the seed is refused with a plain reason and Codex stops for the run; with the variable unset the seed is used.
- [ ] Doctor shows whether the home holds a login and makes no statement about whether it persists.
- [ ] In each of the two stops (no login and no seed; seed on a GitHub-hosted runner), Claude stages still run.
- [ ] The seed file's contents never appear on a command line or in logs.
