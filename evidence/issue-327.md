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

## Re-attempt (review round 2)

Checked again on 2026-12-17; both criteria still cannot be met from this environment:

- `docker info`: client present, "Cannot connect to the Docker daemon at unix:///var/run/docker.sock".
- `gh auth status`: "You are not logged into any GitHub hosts" (no scratch repository, no `workflow_dispatch`).
- `glab auth status`: gitlab.com API returns 401 Unauthorized (no pipeline can be run).
- Pushing and opening pull/merge requests are forbidden in this stage, so no hosted run can be started.

No `toddler doctor` output and no GitLab Sandbox-row result exist; none is claimed. To close
both: run `docs/ci/github-actions.yml` by `workflow_dispatch` on a scratch repository, and
`docs/ci/gitlab-ci.yml` on a gitlab.com hosted runner, then paste the doctor `Server login`,
`Sandbox` (Bubblewrap) and git rows here.

## Review round 3

- GitHub `--for 55` ended every run at once under the default `stageTimeoutMinutes` (180). Both templates now fail early unless `.sandcastle/config.json` sets `stageTimeoutMinutes` below `--for`, and say so in their header; tests pin the pairing.
- GitLab: `--for 170`, `timeout: 3h`, to fit gitlab.com hosted runners (3-hour cap, as recalled from GitLab docs, not checked here). Self-hosted runners can raise both.
- GitHub dry run and GitLab hosted Bubblewrap result: still not observed (no Docker daemon, no forge login, pushing forbidden here). Nothing is claimed.

## Review round 4

- GitLab template sets `FF_GIT_URLS_WITHOUT_TOKENS: "true"` besides the `set-url` reset; a new test uses an included-config `insteadOf` fixture to show `configCredentials` flags such a rewrite (set-url does not remove it).
- GitHub dry run and GitLab hosted Bubblewrap result: still not observed (no Docker daemon, no forge login, pushing forbidden). Nothing is claimed; these two need someone with Docker and forge access.

## Review round 5

Re-checked 2026-12-17: `docker info` still "Cannot connect to the Docker daemon"; `gh auth status` still not logged in; pushing is forbidden. No dry run or hosted GitLab run was possible, so there is still no `toddler doctor` output and no GitLab Sandbox-row result. Nothing is claimed.

By inspection only (not run): the GitHub `docker run --user "$(stat -c %u:%g .)"` is covered by the Dockerfile, which makes `/home/toddler` and `/home/toddler/.toddler` mode 0777 so an arbitrary uid can write. The checkout is mounted at `/work` and owned by that same uid. The dry run is still the only real check of this.

## Review round 6

Re-checked 2026-12-17: `gh auth status` is still not logged in, `bwrap` is not installed here, and pushing or starting hosted runs is forbidden in this stage. The GitHub dry run and the GitLab hosted-runner Sandbox row were not run; no `toddler doctor` output exists and none is claimed. Both need a person with forge access (steps in the round-2 section).

## Review round 7

Re-checked 2026-12-17: `gh auth status` not logged in, `bwrap` absent, pushing and starting hosted runs forbidden. The GitHub dry run and GitLab hosted Sandbox row still were not run; no `toddler doctor` output exists and none is claimed.

## Review round 8

Re-checked 2026-12-18: `gh auth status` not logged in; `glab` on gitlab.com returns 401; Docker daemon unreachable; pushing and starting hosted runs are forbidden in this stage. The GitHub dry run and GitLab hosted Sandbox row were not run; no `toddler doctor` output exists and none is claimed. Both criteria stay open until a person with forge access runs the steps in the round-2 section.

## Review round 9

The GitHub dry run and the GitLab hosted Sandbox row need a person with forge and Docker access; toddler has none and may not push. Both criteria moved to `adult` ticket 334 (`.sandcastle/specs/22-run-on-a-linux-server/issues/334-hosted-runs-of-ci-templates.md`), which will paste the doctor output into this file. No doctor output exists and none is claimed.
