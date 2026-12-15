# Run on a Linux server

## Problem Statement

toddler runs only on a person's Mac. Its sandbox is Seatbelt, which exists only on macOS, and it reads the host's own Claude and Codex sign-ins, the host's `gh` login and the host's git settings. The person wants toddler as a standalone command that also runs headless on a cloud server: on a Linux machine, inside a Docker container, and as a step in a GitHub Actions or GitLab CI workflow. A Mac laptop run must stay as it is.

A server run changes what is at risk. It holds model tokens and a forge token, and no agent may read the forge token or another provider's token (an agent in a Claude stage can still read the Claude token that stage runs on, which issue 312 narrows), it has no person to sign in, and it may be a fresh checkout on a machine that disappears after the job. Agents can read the repository's `.git` and every file in their sandbox, so a token left in git's configuration or in a remote URL would let an agent push. Hosted CI also ends jobs on a clock (six hours on GitHub, one hour by default on GitLab), and a pull request opened with GitHub's job token starts no checks, so landing would wait for checks that never run.

## Solution

toddler gets a second login mode and a second sandbox, and a way to run unattended in short, ended jobs.

- A per-machine setting picks the login source: host logins on a laptop, server logins elsewhere ([spec 6](../6-provider-logins/spec.md), issues 311 to 315).
- On Linux the sandbox is Bubblewrap, which Sandcastle 0.14.0 already ships. toddler never runs an agent unsandboxed. A container or runner that blocks Bubblewrap makes toddler refuse to start and print the flags that fix it. There is no mode that treats the container as the sandbox.
- A server pushes through a credential helper that reads the forge token from the environment, with a GitHub App token on GitHub and a project access token on GitLab. A server-mode run refuses to start while a credential sits in `.git/config` or a remote URL.
- A run can be told how long it has (`toddler run --for <minutes>`). It starts no stage that cannot finish, exits with a code that says what happened, and writes a Markdown summary.
- With no saved state, a run resumes from the forge: it adopts open toddler requests as landing jobs and removes toddler branches that have no request.
- A Dockerfile, a public image on each version tag, GitHub Actions and GitLab CI templates, and a README section make it usable. A person runs one real smoke on each target.

Where toddler runs, and what each place supports:

| Place | Login | Sandbox | Claude | Codex | State |
| --- | --- | --- | --- | --- | --- |
| Mac laptop | host | Seatbelt | host login | host login | on disk |
| Linux server or VM | either | Bubblewrap | either | either | on disk |
| Docker with a volume | server | Bubblewrap | setup token | on the volume | on the volume |
| GitHub Actions | server | Bubblewrap | setup token | off | rebuilt from the forge |
| GitLab CI | server | Bubblewrap | setup token | off | rebuilt from the forge |

Linux support is a requirement. Whether Bubblewrap runs on each hosted runner is unproven today; issues 320, 321 and 325 prove it first.

## User Stories

1. As a person with a cloud server, I want toddler to run there headless, so that it works my issues without my laptop.
2. As a person with a laptop, I want nothing to change, so that my nightly Mac runs keep working.
3. As an operator, I want toddler to refuse to run an agent unsandboxed, so that an agent never sees the forge token or another provider's token. An agent in a Claude stage can read the Claude token that stage runs on; issue 312 narrows that leak.
4. As an operator, I want every secret to reach a sandbox only through a private file written from stdin, so that no command line, process listing, flag, git remote or `.git/config` holds it.
5. As an operator, I want a run in a container that blocks Bubblewrap to stop and name the flags that fix it, so that I fix the container instead of weakening the sandbox.
6. As an operator of a GitHub workflow, I want toddler to push with a GitHub App token, so that its pull requests start the project's checks.
7. As an operator, I want a server-mode run to fail loudly when the checkout left a token in git's effective configuration (an extra header, an included file, a URL rewrite or a remote URL), so that an agent cannot push with it.
8. As an operator of hosted CI, I want a run to end before the job limit with a clear exit code and summary, so that I am not billed for waiting and I can see what landed.
9. As an operator of an ephemeral runner, I want a fresh checkout to pick up open toddler requests, so that work already in flight keeps landing.
10. As an operator, I want a Dockerfile and a ready public image, so that I run toddler in a container without building it each time.
11. As an operator, I want workflow templates for GitHub Actions and GitLab CI, so that I start from a safe setup.
12. As a reader of the README, I want a section on running on a Linux or cloud server, so that I find login modes, Docker, workflows, secret rules and limits in one place.
13. As the toddler maintainer, I want Linux CI for toddler itself, so that Linux-only behaviour is tested when toddler lands its own changes.

## Implementation Decisions

- **Secret rule (requirement, from PR #105).** Every secret reaches a sandbox only through the setup command's stdin into a private `0600` file. Never a command line, an environment export, a toddler flag, a git remote URL or `.git/config`. toddler itself receives secrets only as environment variables or `*_FILE` paths; no toddler flag takes a secret, and the documented Docker way is `-e NAME` or `--env-file`, never `-e NAME=value` on a shared command line. Sandcastle copies every key declared in a project's `.sandcastle/.env` into each sandbox's environment, and on Bubblewrap into bwrap's command line, so each server secret variable (and its `*_FILE` name) is added to the list toddler blanks there, and each secret test also runs with the secret declared in that file. Tests that guard it live in issues 312 (Claude token), 321 (Bubblewrap, process listing) and 322 (git).
- **Sandbox by platform.** macOS uses Seatbelt, Linux uses Bubblewrap, chosen by platform. The existing Seatbelt-only entry point is made platform-neutral. Leftover cleanup and the agent sweep learn the `sandcastle-bwrap-` prefix beside `sandcastle-seatbelt-`. There is no unsandboxed fallback and no opt-in container mode; a failed Bubblewrap check is a startup refusal with Sandcastle's fix command.
- **Bubblewrap on runners.** Ubuntu 24.04 blocks unprivileged user namespaces until a sysctl or an AppArmor profile allows them; Docker needs seccomp, AppArmor and `/proc` allowances because Bubblewrap mounts its own `/proc`. Issue 320 proves the sysctl route on GitHub's `ubuntu-24.04`; issue 325 proves the Docker flags. Whether to document three `--security-opt` flags or ship a seccomp profile file, and whether GitLab's hosted runners allow Bubblewrap, are round-2 questions that wait for that proof.
- **Git on servers.** Push goes through a credential helper that reads the forge token from the environment, so nothing persists. Commit name and email come from settings or the GitHub App identity, because a fresh container has none. Server-mode doctor fails while git's effective configuration holds a credential (extra headers, included files, URL rewrites and remote URLs, read with includes followed, because the current GitHub checkout keeps its token in an included file), and when the token acts as `github-actions[bot]` (the workflow's `GITHUB_TOKEN`), whose pull requests start no checks. The two tokens have the same shape, so the test is identity: GitHub's answer for the token, else the author of the first pull request toddler opens. The forge token is never given to a sandbox (spec 7). `forge: "none"` stays laptop-only.
- **Time-boxed runs.** `toddler run --for <minutes>` starts no stage whose timeout would pass the deadline and then exits cleanly. Exit codes distinguish landed, needs attention and waiting on quota. In server mode, quota running out ends the run with the waiting-on-quota code instead of sleeping. A Markdown summary goes to `$GITHUB_STEP_SUMMARY` or a named file.
- **State rebuilt from the forge.** With no state file, a run adopts open `toddler/issue-N` requests as landing jobs and deletes toddler branches that have no request, never forcing. Stages cut off by the job limit are redone. Pushing state after every stage was considered and not chosen.
- **Packaging.** A Dockerfile (Node 22, git, bubblewrap, procps, lsof, gh, glab, pinned `claude` and `codex`, a non-root user, `TODDLER_LOGIN=server`, a `TODDLER_HOME` volume). A release workflow pushes a public image to GitHub Container Registry on each version tag. Workflow templates: GitHub Actions (schedule and manual trigger, a concurrency group, `persist-credentials: false`, a GitHub App token step, the user-namespace step, secrets as environment variables, a log artifact) and GitLab CI (schedule rules, `resource_group`, the image, masked variables, a project access token, because a CI job token cannot open merge requests).
- **Logs in CI.** A run keeps its run log and summary as an artifact for seven days. Stage transcripts are not published: in a public repository any signed-in GitHub user can download a run's artifacts.
- **Concurrency.** Two runs on one project are prevented by a workflow concurrency group or a GitLab `resource_group`, because the lock file is per disk.
- **Public repositories.** Workflows run on a schedule or by hand, never on fork pull requests, and Codex does not run on hosted CI.
- **Machine tools.** The image carries `lsof` and `procps`, which toddler uses. Open issue 304 in [spec 21](../21-multiple-projects/spec.md) reads macOS memory pressure only and gets a Linux note.
- **Out of the picture.** toddler still runs inside a checkout; workflows and the Docker example clone first, and toddler gains no clone command.

## Testing Decisions

- A good test checks external behaviour: what a sandbox process can see, which commands and process-listing lines hold a secret, what `.git/config` and remote URLs contain, which exit code a run returns, and which branches and requests exist after a resume. It does not check the source text.
- Secret-handling tests use a distinctive fake secret and scan every command toddler starts, the live process listing during a stage, `.git/config`, every remote URL and the run log. They run under Seatbelt and, on Linux CI, under Bubblewrap.
- Bubblewrap tests need a Linux runner with user namespaces allowed; issue 320 provides it. Platform-neutral logic is tested with fakes on any machine.
- Time-limit and resume tests use a fake clock, a fake forge and a fake provider, as the existing scheduler and landing tests do.
- Docker and workflow files are exercised by a CI job that builds the image and runs `toddler doctor` and a Bubblewrap smoke inside it. Real end-to-end runs in GitHub Actions and Docker are a person's job (issue 329).

## Out of Scope

- An opt-in mode that treats the container as the sandbox, or any unsandboxed run.
- An OpenAI API key for Codex, and Codex on hosted CI.
- A toddler-held full Claude login on servers (see spec 6's out of scope).
- Native Windows. WSL2 is a Linux and is covered.
- Kubernetes pods and runners that forbid the Bubblewrap flags.
- Pushing unfinished branches and state after every stage.
- Publishing stage transcripts from CI.
- A clone command, or running without a checkout.
- Auto-detecting server mode from `CI`.

## Further Notes

- Logins and the secret path are specified in [spec 6](../6-provider-logins/spec.md) (issues 311 to 315). The server-mode git and time-limit issues (322, 323) wait for the login switch (311), the workflow templates wait for the Claude server login (312), and the live smoke waits for 313 to 315. The Linux CI, sandbox, resume and Dockerfile issues stand alone.
- Anthropic documents `claude setup-token` for CI. `rate_limit_event` stream lines are undocumented; issue 313 handles their absence.
- Pushing `.github/workflows` files needs a forge login with the `workflow` scope; a refused push is reported by the run.
- Round 2, after issues 320, 321 and 325 prove Bubblewrap on real runners: the Docker flags or a seccomp profile, GitLab hosted runners, and how often the schedule runs once job time and quota windows are measured.
