---
title: Hosted dry runs of the GitHub and GitLab templates
labels: [adult]
blocked_by: [327]
parent: 22
status: open
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

A person with GitHub, GitLab and Docker access runs the two CI templates from [issue 327](327-workflow-templates.md) once each on hosted runners and records what `toddler doctor` printed. Toddler cannot do this itself: it has no forge login, no Docker daemon and may not push or start hosted runs.

## Acceptance criteria

- [ ] A dry run of `docs/ci/github-actions.yml` on a scratch repository (started by `workflow_dispatch`) starts toddler and reaches `toddler doctor` with the server login and Bubblewrap rows passing; the doctor output is pasted into `evidence/issue-327.md`.
- [ ] `docs/ci/gitlab-ci.yml` is run on a gitlab.com hosted runner and the doctor Sandbox row (pass or fail) and git row are recorded in `evidence/issue-327.md` as the answer to the round-2 Bubblewrap question.
