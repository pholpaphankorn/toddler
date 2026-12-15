---
title: Credential-free git on servers
labels: [toddler, parallel-safe]
blocked_by: []
parent: 22
status: open
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

In server mode, toddler pushes and opens pull or merge requests with a token read from the environment (or a `*_FILE` path), through a credential helper that supplies it to git at the moment of the push. The token is never written to `.git/config`, a remote URL, a command line, a toddler flag or a file an agent can read, and it is never handed to a sandbox. Commit name and email come from settings, or from the GitHub App's identity, because a fresh container has no git identity.

Agents can read the repository's `.git`, so a token left there by the checkout would let an agent push. Server-mode doctor fails, and `toddler run` refuses to start, while `.git/config` or any remote URL holds a credential. It also fails when the GitHub token is the workflow's `GITHUB_TOKEN`, because pull requests opened with it start no checks, so landing would wait for checks that never run. The fix message says to use a GitHub App token (GitLab: a project access token, since a CI job token cannot open merge requests) and, for GitHub's checkout, to disable persisted credentials.

## Acceptance criteria

- [ ] A push in server mode succeeds against a fake git remote that requires the token, with the token supplied only by the credential helper from the environment.
- [ ] Test: during and after a push, the token is absent from `.git/config`, every remote URL, every command line toddler starts, the live process listing and the run log.
- [ ] Test: the token is never present in a sandbox's files or environment, checked from inside a fake sandbox.
- [ ] A repository whose `.git/config` holds a token (the shape GitHub's checkout leaves) or whose remote URL embeds one makes server-mode doctor fail and `toddler run` refuse to start, naming the file or remote but not printing the token.
- [ ] A `GITHUB_TOKEN`-shaped token in server mode is refused with a message that names the GitHub App alternative.
- [ ] Commit author name and email come from settings, or the App identity when set; with neither, doctor fails with a message naming the settings.
- [ ] Host mode git behaviour is unchanged.
