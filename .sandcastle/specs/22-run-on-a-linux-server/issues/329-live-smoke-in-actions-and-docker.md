---
title: Live smoke in GitHub Actions and Docker
labels: [adult]
blocked_by: [315, 328]
parent: 22
status: open
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

A person runs toddler for real, twice, and records what happened. First, one real run in GitHub Actions on a scratch repository with a few toddler issues, using the template from [issue 327](327-workflow-templates.md), a GitHub App token and a Claude setup token kept in the repository's secrets. Second, one run in Docker with a mounted volume on a Linux host, with the Claude setup token and, there, Codex signed in with `toddler login codex` ([issue 315](../../6-provider-logins/issues/315-codex-home-on-long-lived-servers.md)). The person records feedback: what failed, what was unclear, quota readings with a setup token, the time a run took against its limit, and whether the pull requests started the scratch repository's checks. Findings become new toddler issues.

## Acceptance criteria

- [ ] A GitHub Actions run on a scratch repository lands at least one issue through a pull request that started that repository's checks.
- [ ] The run ended before the job limit with a clear exit code and a job summary.
- [ ] A Docker run with a volume lands at least one issue with Claude and one with Codex, and a second container start on the same volume keeps the Codex login.
- [ ] No token appears in either run's logs, summary or artifacts, and `.git/config` held none.
- [ ] Feedback is written to the repository's run-feedback folder, and each defect found has an issue.
