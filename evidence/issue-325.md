# Issue 325: Dockerfile evidence

Not yet proven: this stage ran on macOS with no Docker daemon
(`Cannot connect to the Docker daemon`), so the image was never built here.

Written and waiting for the first CI run: `Dockerfile`, `.dockerignore`,
`scripts/smoke-docker.sh`, the `docker` job in `.github/workflows/ci.yml`,
`docs/docker.md`. The job checks every acceptance criterion except the
documentation one (non-root, tool versions, Bubblewrap smoke, doctor Sandbox row
with and without flags, image history and env, volume survival).

Flag proof: the documented set is `--security-opt seccomp=unconfined
--security-opt apparmor=unconfined --security-opt systempaths=unconfined`; no
seccomp profile file ships. Still the expected answer, not an observed one: Ubuntu 24.04 hosts also need the
host sysctl (now in the CI job and docs/docker.md).
A person must paste the `docker` job's output below, and if the three flags
fail on `ubuntu-24.04`, replace them with a profile file.

## CI output

(pending)

## Update (review round 5)

Fixed two defects found in review: `scripts/smoke-docker.sh` now gives every
container a git identity (`GIT_AUTHOR_*`/`GIT_COMMITTER_*`) so `toddler init`'s
commit succeeds before `toddler doctor` runs, and chains with `&&` so an init
failure is no longer hidden; `tests/sandbox.test.ts` passes `inContainer=false`
explicitly so the non-container case holds inside a container.

Still not observed: this sandbox is macOS with a Docker client but no daemon
(`Cannot connect to the Docker daemon`), so no image build, doctor run or smoke
ran here. The flags-vs-profile verdict stays the expected answer (three
`--security-opt` flags, no profile file) until the `docker` CI job or
`scripts/smoke-docker.sh` runs on a Linux Docker host; paste its output above.

## Update (review round)

Still no observed proof: this stage has no Docker daemon and may not push, so the
`docker` CI job cannot be run from here. Added this round: a unit test
(`tests/sandbox.test.ts`, runs on Linux CI) asserting `checkSandbox('linux', true)`
appends the exact `docker run --security-opt seccomp=unconfined ...` line the CI
smoke depends on; README now links docs/docker.md.
Open: the first CI run's `docker` job output and the flags-vs-profile verdict
must be pasted above by whoever pushes the branch.

## Update (final review round)

Still no Docker daemon here (`Cannot connect to the Docker daemon`), so no image build, doctor run or flag verdict exists yet. The three review findings about them cannot be closed from this environment.

Checked without Docker (network available):

- `npm view` confirms @anthropic-ai/claude-code@2.1.347 and @openai/codex@0.177.4 exist.
- gh 2.74.0 and glab 1.60.0 release URLs return HTTP 200 for linux amd64 and arm64.
- Tarball listings match the Dockerfile extract paths: `gh_2.74.0_linux_<arch>/bin/gh` and `bin/glab`, both arches.

docs/docker.md no longer states the flag reasons or the Ubuntu 24.04 sysctl need as observed fact; they are marked unconfirmed until the `docker` CI job runs.
Next step for whoever pushes: run the `docker` job (or `scripts/smoke-docker.sh` on a Linux Docker host), paste its output under "CI output", and replace the flags with a profile file if they fail.

## Update (review round 4)

- `scripts/smoke-docker.sh`: the Bubblewrap smoke now passes `--unshare-pid` (needed for `--proc /proc` as an unprivileged user) and asserts `user: toddler` and `private /tmp: [inside]`.
- `dockerSandboxFix` now also names the host sysctl `kernel.apparmor_restrict_unprivileged_userns=0` for Ubuntu 24.04+ hosts.
- Still unproven: no Docker daemon here, so the image build, doctor with/without flags and the flags-vs-profile verdict wait on the CI `docker` job. `npm test`: 681 pass, 0 fail.

## Update (review round 5)

- Host-mounted checkout: image now sets HOME, makes home and TODDLER_HOME mode 0777 and `git config --system safe.directory /work`; docs use `--user "$(id -u):$(id -g)"`; `scripts/smoke-docker.sh` runs doctor on a host-mounted checkout under the caller uid.
- Still unobserved: docker is installed here but its daemon is not running (`Cannot connect to the Docker daemon`), so no build or smoke output exists. The first CI `docker` run remains the proof of the flags-vs-profile verdict; nothing is claimed as observed.
