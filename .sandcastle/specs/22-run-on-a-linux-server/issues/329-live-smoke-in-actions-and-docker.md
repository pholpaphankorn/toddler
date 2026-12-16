---
title: Live smoke in GitHub Actions and Docker
labels: [adult]
blocked_by: [313, 314, 315, 328]
parent: 22
status: open
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

Toddler is run for real, twice, and what happened is recorded. Only two steps need the maintainer's own sign-in, and they do them: creating the Claude setup token and installing the GitHub App on the scratch repository (the setup token is kept through a secret request, never typed into a card). An agent can do the rest with their consent: create the scratch repository, run the workflow and the Docker run, and write the feedback. The issue stays `adult` so toddler never picks it. First, one real run in GitHub Actions on a scratch repository with a few toddler issues, using the template from [issue 327](327-workflow-templates.md), a GitHub App token and a Claude setup token kept in the repository's secrets. Second, one run in Docker with a mounted volume on a Linux host, with the Claude setup token and, there, Codex signed in with `toddler login codex` ([issue 315](../../6-provider-logins/issues/315-codex-home-on-long-lived-servers.md)). The feedback records what failed, what was unclear, quota readings with a setup token, the time a run took against its limit, and whether the pull requests started the scratch repository's checks. Findings become new toddler issues.

## Acceptance criteria

- [ ] A GitHub Actions run on a scratch repository lands at least one issue through a pull request that started that repository's checks.
- [ ] The run ended before the job limit with a clear exit code and a job summary.
- [ ] A Docker run with a volume lands at least one issue with Claude and one with Codex, and a second container start on the same volume keeps the Codex login.
- [ ] No token appears in either run's logs, summary or artifacts, and `.git/config` held none.
- [ ] In a real Claude stage in the Docker run, a tool command run by the agent reports whether `CLAUDE_CODE_OAUTH_TOKEN` is set in its environment, printing only set or unset and never the value; it reports unset. Claude Code itself keeps its token out of the commands it runs (toddler sets no `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which would refuse every command in a stage), so a fake `claude` cannot prove it; only the real one can. If it reports set, that is recorded as a defect.
- [ ] Feedback is written to the repository's run-feedback folder, and each defect found has an issue.
