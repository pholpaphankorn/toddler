---
title: How toddler setup signs in and toddler logout revokes
labels: [wayfinder:grilling, adult]
blocked_by: [30, 31, 33]
parent: 6
status: closed
---
## Question

The user-facing flows: how `toddler setup` signs each provider in to toddler's store (headless-capable, which flow per provider, what it checks afterwards), and what `toddler logout [codex|claude]` deletes and revokes. Includes what `setup` says to users whose host CLI is already signed in (no import).

## Answer

Answered 2026-12-15 from the headless-toddler plan of 2026-12-15.

- **`toddler setup`:** unchanged in host mode; it runs the host `claude auth login` / `codex login`, and toddler imports nothing. In server mode there is no browser step: Claude is a secret the operator supplies; Codex is `toddler login codex`, which runs `codex login --device-auth` against the toddler `CODEX_HOME`.
- **`toddler logout codex`:** deletes the toddler `CODEX_HOME` login and revokes it provider-side best effort. [Issue 315](315-codex-home-on-long-lived-servers.md).
- **`toddler logout claude`:** not built. Toddler stores no Claude login in server mode; no documented way to revoke a setup token exists, so after a leak the operator removes it from every secret store and creates a new one. Host mode's `claude auth logout` stays the user's own.
- A user whose host CLI is already signed in is told host mode uses it as is; nothing is copied.
