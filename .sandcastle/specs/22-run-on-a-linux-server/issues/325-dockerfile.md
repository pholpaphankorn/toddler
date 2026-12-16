---
title: Dockerfile for running toddler in a container
labels: [toddler]
blocked_by: [321]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

A Dockerfile that runs toddler on Linux: Node 22, git, bubblewrap, procps, lsof, the `gh` and `glab` clients, pinned versions of `claude` and `codex`, a non-root user, `TODDLER_LOGIN=server` and a `TODDLER_HOME` volume. The README-facing docs in the repository explain how to run it so Bubblewrap works (the `docker run` allowances for seccomp, AppArmor and `/proc`, proven in this issue), and how to pass secrets with `-e NAME` or `--env-file` (never `-e NAME=value`, and never an image layer or build argument). A CI job builds the image and runs `toddler doctor` and a Bubblewrap smoke inside it. The proof settles the round-2 question whether three `--security-opt` flags are enough or a seccomp profile file should ship.

## Acceptance criteria

- [ ] The image builds in CI and starts as a non-root user.
- [ ] Inside the image, `toddler doctor` passes its sandbox row when run with the documented flags, and fails with the fix command without them.
- [ ] The Bubblewrap smoke inside the container prints its own user and a private `/tmp`.
- [ ] `git`, `lsof`, `ps`, `gh`, `glab`, `claude` and `codex` are present at their pinned versions.
- [ ] The documentation shows secrets passed only by `-e NAME` or `--env-file`, and no layer, build argument or image environment holds a secret (checked with the image history).
- [ ] State written under `TODDLER_HOME` survives a container restart when a volume is mounted.
- [ ] The result of the Docker flag proof (flags or seccomp profile) is recorded in the issue's evidence.
