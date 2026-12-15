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
