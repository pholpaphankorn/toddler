---
title: README: run on a Linux or cloud server
labels: [toddler]
blocked_by: [327]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

The README stops saying toddler is macOS only and gains a section on running on a Linux or cloud server. The introduction and the "Run from a normal macOS terminal" lines say Seatbelt on macOS and Bubblewrap on Linux, and keep the rule that the runner never falls back to unsandboxed execution. The new section covers: the two login modes and the `TODDLER_LOGIN` setting; how each provider is signed in on a server (Claude setup token, Codex only on a long-lived host); running in Docker, with the flags that make Bubblewrap work and the image; the GitHub Actions and GitLab CI templates; the secret rules (every secret reaches a sandbox only through stdin into a private file; secrets reach toddler only as environment variables or `*_FILE` paths; never a flag, a remote URL or `.git/config`); resuming on a fresh checkout; exit codes and the summary; and the limits (no unsandboxed mode, no Codex on hosted CI and never a Codex seed file on a runner that starts fresh, quota unknown until the first Claude stage, a job limit ends a run, and that an agent can read the Claude token it runs on, and that no documented way to revoke a setup token exists). The Authentication section and the Quota and stopping section are updated where server mode changes them.

## Acceptance criteria

- [ ] No line of the README still says toddler runs only on macOS or only in Seatbelt.
- [ ] The new section covers each topic listed above, and every command and setting it names exists in the shipped code and templates.
- [ ] The README says an agent in a server-mode Claude stage can read the setup token it runs on, that no documented way to revoke a setup token exists, so a leaked token can stay valid until it expires (up to a year); and what to do if one leaks: remove it from every secret store and create a new one.
- [ ] The README says never to give `CODEX_AUTH_JSON_FILE` to a runner that starts fresh, and that only GitHub-hosted runners are detected, so GitLab and other short-lived hosts are not guarded automatically.
- [ ] The README states the secret rule and the never-unsandboxed rule in plain words.
- [ ] Links to the Dockerfile, the image and both templates resolve.
- [ ] The Authentication and Quota sections describe host and server modes consistently.
