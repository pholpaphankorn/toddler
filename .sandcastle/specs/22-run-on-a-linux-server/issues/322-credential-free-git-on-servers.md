---
title: Credential-free git on servers
labels: [toddler, parallel-safe]
blocked_by: [311]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

In server mode, toddler pushes and opens pull or merge requests with a token read from the environment (or a `*_FILE` path), through a credential helper that supplies it to git at the moment of the push. The token is never written to `.git/config`, a remote URL, a command line, a toddler flag or a file an agent can read, and it is never handed to a sandbox. Commit name and email come from settings, or from the GitHub App's identity, because a fresh container has no git identity.

Agents can read the repository's `.git`, so a token left there by the checkout would let an agent push. Server-mode doctor fails, and `toddler run` refuses to start, while git's effective configuration holds a credential: read with includes followed (for example `git config --show-origin --get-regexp` over `http.*.extraheader`, `url.*` rewrites and remote URLs), not by reading `.git/config` as text, because the current GitHub checkout keeps its token in a file under the runner's temp folder and leaves only an include line in `.git/config`, and git still sends that header before any credential helper. The workflow's `GITHUB_TOKEN` and a GitHub App token are both installation tokens of the same `ghs_` form, so toddler tests identity, not shape: at doctor time it asks GitHub which bot the token acts as and refuses `github-actions[bot]`, because pull requests opened with it start no checks and landing would wait for checks that never run. If GitHub offers no identity answer for an installation token, doctor warns instead of refusing, and the run checks the author of the first pull request it opens, stopping with the same message when that author is `github-actions[bot]`. The fix message says to use a GitHub App token (GitLab: a project access token, since a CI job token cannot open merge requests) and, for GitHub's checkout, to disable persisted credentials.

## Acceptance criteria

- [ ] A push in server mode succeeds against a fake git remote that requires the token, with the token supplied only by the credential helper from the environment.
- [ ] Test, run once with the fake token also declared in the project's `.sandcastle/.env`: it never reaches the sandbox's environment or bwrap's command line.
- [ ] The forge token variable is added to the list of variables toddler blanks in every sandbox environment.
- [ ] Test: during and after a push, the token is absent from `.git/config`, every remote URL, every command line toddler starts, the live process listing and the run log.
- [ ] Test: the token is never present in a sandbox's files or environment, checked from inside a fake sandbox.
- [ ] A repository whose effective git configuration holds a token, in each shape: an extra header set in `.git/config`, the same header reached through an include of a file outside `.git` (the shape the current GitHub checkout leaves), a URL rewrite, or a remote URL that embeds one, makes server-mode doctor fail and `toddler run` refuse to start, naming the file or remote but not printing the token.
- [ ] With a fake GitHub that answers the token's identity as `github-actions[bot]`, server-mode doctor fails and `toddler run` refuses to start, with a message that names the GitHub App alternative; an App identity passes, though both tokens start with `ghs_`.
- [ ] With a fake GitHub that gives no identity answer, doctor warns, and the run stops when the first pull request it opens is authored by `github-actions[bot]`.
- [ ] Commit author name and email come from settings, or the App identity when set; with neither, doctor fails with a message naming the settings.
- [ ] Host mode git behaviour is unchanged.
