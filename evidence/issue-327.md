# Issue 327: CI templates evidence

Templates: `docs/ci/github-actions.yml` and `docs/ci/gitlab-ci.yml`. `tests/ci-templates.test.ts`
parses both (with Ruby's YAML), checks triggers, concurrency, `persist-credentials: false`, the
App token and user-namespace steps, the artifact paths and seven-day retention, that `--for`
is below the job limit, that no secret appears as a flag or inline value, that both set a
commit identity, and that the GitLab `git remote set-url origin` line turns a clone with the
job token in `origin` into one where `configCredentials` (doctor's git row) finds nothing.

## Review fixes

- Both templates set `TODDLER_GIT_NAME`/`TODDLER_GIT_EMAIL` (serverStartup needs a commit identity).
- GitHub `--for` is 55: the App installation token lasts one hour and cannot be renewed.
- GitLab adds `safe.directory "$CI_PROJECT_DIR"` for the root-owned clone (not run on a runner).

## Not observed

This sandbox has no Docker daemon, network or GitHub/GitLab account, so two criteria are still open:

- **GitHub dry run** (scratch repository, `workflow_dispatch`, `toddler doctor` server login and
  Bubblewrap rows): not run. `docker info` here: "Cannot connect to the Docker daemon".
- **GitLab Bubblewrap on hosted runners**: not run, so there is no result. Untested prediction:
  fails without the `--security-opt` flags.
