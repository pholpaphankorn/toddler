---
title: GitHub Actions and GitLab CI templates
labels: [toddler]
blocked_by: [312, 322, 323, 325]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

Two templates a project copies to run toddler headless. GitHub Actions: runs on a schedule and by hand, never on fork pull requests; a concurrency group so two runs never share a project; checkout with `persist-credentials: false`; a step that mints a GitHub App token; the user-namespace allowance for Bubblewrap; secrets passed as environment variables (the Claude setup token and the App key), never as flags; `TODDLER_LOGIN=server`; `toddler run --for` set below the job limit; the run summary shown as the job summary; and the run log and summary kept as an artifact for seven days. Stage transcripts are not uploaded. GitLab CI: schedule rules, a `resource_group`, the published image, masked variables, a project access token, and the same `--for` and summary. GitLab's clone leaves the job token in `origin`'s URL, which [issue 322](322-credential-free-git-on-servers.md) refuses, so the GitLab template first resets `origin` to a credential-free URL (or enables the runner's `FF_GIT_URLS_WITHOUT_TOKENS` setting). Neither template runs Codex.

## Acceptance criteria

- [ ] The GitHub template parses as a valid workflow and has the schedule and manual triggers, no pull request trigger, a concurrency group, `persist-credentials: false`, the App token step, and the user-namespace step.
- [ ] Every secret in the GitHub template is passed as an environment variable from a secret; none appears in a command line, and a test scans both templates for `--token`-style flags and inline secret values.
- [ ] The artifact step uploads only the run log and summary, with seven-day retention, and no `.sandcastle/logs` transcripts.
- [ ] The GitLab template parses as a valid pipeline and has schedule rules, a `resource_group`, masked variables and a project access token.
- [ ] The GitLab template starts toddler with a credential-free `origin`, so doctor's git row passes in a pipeline whose clone put the job token in the URL, shown with a fixture of that clone's configuration.
- [ ] Both templates set `--for` below their job limit (six hours on GitHub, the pipeline timeout on GitLab).
- [ ] (Moved to [issue 334](334-hosted-runs-of-ci-templates.md), which a person must do.) A dry run of the GitHub template against a scratch repository starts toddler and reaches `toddler doctor` with the server login and Bubblewrap rows passing; the output is kept in the evidence folder.
- [ ] (Moved to [issue 334](334-hosted-runs-of-ci-templates.md), which a person must do.) The GitLab Bubblewrap result on hosted runners is recorded as evidence for the round-2 question, whether or not it passes.
