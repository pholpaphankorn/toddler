# Issue 327: CI templates evidence

Templates: `docs/ci/github-actions.yml` and `docs/ci/gitlab-ci.yml`. `tests/ci-templates.test.ts`
parses both (with Ruby's YAML), checks triggers, concurrency, `persist-credentials: false`, the
App token and user-namespace steps, the artifact paths and seven-day retention, that `--for 330`
is below the six-hour limit, that no secret appears as a flag or inline value, and that the
GitLab `git remote set-url origin` line turns a clone with the job token in `origin` into one
where `configCredentials` (doctor's git row) finds nothing.

## Not observed

- **GitHub dry run against a scratch repository** was not done: this stage had no network or
  GitHub account. After copying the template to a scratch repository, run it with
  `workflow_dispatch` and keep the `toddler doctor` output here; the server login and
  Bubblewrap rows are expected to pass (the same sysctl and docker flags pass in CI's `docker`
  job).
- **GitLab Bubblewrap on hosted runners** was not tried, for the same reason. The shared Linux
  runners are Docker-executor containers without the three `--security-opt` flags, so Bubblewrap
  is likely to fail there. This is untested and still open for the round-2 question.
