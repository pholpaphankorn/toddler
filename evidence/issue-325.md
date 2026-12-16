# Issue 325: Dockerfile evidence

## Status: observed on two Docker hosts

`scripts/smoke-docker.sh` has run in full, and passed, on two hosts:

- GitHub Actions `ubuntu-24.04` (amd64), the `docker` job of run 49633564036, on
  the branch before it was rebased onto the current main.
- Docker Desktop for Mac (arm64, Docker 28.0.4, LinuxKit kernel 6.10), on the
  branch as it lands: rebased onto the current main, with the smoke script
  printing every check's observation.

The pull request's own `docker` job runs the same script again on the version
that lands.

## Flag proof verdict

The three documented flags are enough, so no seccomp profile file ships:
`--security-opt seccomp=unconfined --security-opt apparmor=unconfined
--security-opt systempaths=unconfined`. With them the Bubblewrap smoke and the
doctor sandbox row pass on both hosts. Without them the doctor sandbox row fails
on both hosts and prints the `docker run --security-opt ...` fix line.

Which flags a host needs differs. On the Docker Desktop above (`docker info`
reports no AppArmor and its default seccomp profile as unconfined), only
`systempaths=unconfined` mattered. Bubblewrap smoke
(`--unshare-user --unshare-pid --ro-bind / / --tmpfs /tmp --dev /dev --proc /proc`)
for each set of flags there:

| Flags passed           | Result                                                              |
| ---------------------- | ------------------------------------------------------------------- |
| none                   | `bwrap: Can't mount proc on /newroot/proc: Operation not permitted` |
| seccomp                | same failure                                                        |
| apparmor               | same failure                                                        |
| seccomp + apparmor     | same failure                                                        |
| systempaths            | `user: toddler`                                                     |
| seccomp + systempaths  | `user: toddler`                                                     |
| apparmor + systempaths | `user: toddler`                                                     |
| all three              | `user: toddler`                                                     |

On `ubuntu-24.04` the job sets `kernel.apparmor_restrict_unprivileged_userns=0`
on the host first. Without the flags Bubblewrap there cannot create a namespace
at all (`bwrap: No permissions to create new namespace`). Which single flags
that host needs was not measured; the documented answer stays all three.

## Acceptance criteria

| Criterion                                     | GitHub `ubuntu-24.04`                                                                                              | Docker Desktop arm64                                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Image builds; starts non-root                 | built; `id -u` is not 0                                                                                            | built; `uid: 10001`                                                                                                |
| Doctor sandbox row with the flags             | `OK   Sandbox: Bubblewrap available`                                                                               | `OK   Sandbox: Bubblewrap available`                                                                               |
| Doctor sandbox row without them, with the fix | `FAIL Sandbox: ... bwrap: No permissions to create new namespace ...` and the `docker run --security-opt ...` line | `FAIL Sandbox: bwrap cannot mount /proc: ... Operation not permitted` and the `docker run --security-opt ...` line |
| Bubblewrap smoke: own user, private `/tmp`    | `user: toddler (uid 10001)`, `private /tmp: [inside]`                                                              | `user: toddler (uid 10001)`, `private /tmp: [inside]`                                                              |
| Pinned tools                                  | see below                                                                                                          | see below                                                                                                          |
| No secret in history or image env             | history and env printed; scan passed                                                                               | `no secret-looking text in the history or the image env`                                                           |
| `TODDLER_HOME` survives a restart             | volume step passed (printed nothing then)                                                                          | `marker after restart: kept`                                                                                       |
| Host-mounted checkout under `--user`          | `OK   Sandbox`                                                                                                     | `OK   Sandbox`                                                                                                     |

The documentation criterion is met by reading: `docs/docker.md` passes secrets
only by `-e NAME` or `--env-file` and says never `-e NAME=value`, a build
argument or an image layer.

Both hosts print `FAIL` rows for Codex and Claude logins and quota. The smoke
gives the container no login, so those rows are expected and are not part of
the flags verdict.

Tool versions observed on both hosts: git 2.39.5, lsof 4.95.0, procps-ng 4.0.2,
gh 2.74.0, glab 1.60.0, Claude Code 2.1.347, codex-cli 0.177.4, bubblewrap 0.8.0.

## Reading the GitHub run

An earlier note here said run 49633564036 skipped the doctor row without the
flags, the history and env scan, and the volume check. It did not: the job log
shows each section's header and output, then `all docker checks passed`. The
volume check printed only its header because a passing `test` prints nothing.
The smoke script now prints what each check observed (`uid:`, the secret scan
result and `marker after restart:`), so a log reader sees every check run.

The changed checks can fail. A derived image running as root stops the script
at `uid: 0` with exit 1. A derived image with `ENV GH_TOKEN=...` fails the
history scan. A restart without the volume fails to read the marker.

## Pinning of git, lsof and procps

The base image is pinned by digest (`node:22.18-bookworm-slim@sha256:752ea8a2...`),
fixing the Debian bookworm snapshot. The apt packages install from the live
bookworm repos, so security point releases can still move them; exact
`package=version` pins would break the build when Debian retires old versions.
The smoke script asserts the series instead: git 2.39.x, lsof 4.95, procps-ng
4.0.x, which both hosts showed.

## Doctor probe

Sandcastle's own probe only runs `bwrap --ro-bind / / true`, which passes in a
container without `systempaths=unconfined`. So `checkSandbox` (`src/sandbox.ts`)
also runs bwrap with `--unshare-pid --dev --proc`, as real runs do. On Docker
Desktop that extra probe is what fails without the flags.
