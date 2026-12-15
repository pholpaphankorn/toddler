# Issue 325: Dockerfile evidence

## Current status: written, not yet observed

No Docker proof exists yet. Every stage so far ran on macOS with the Docker
client installed but no daemon (`Cannot connect to the Docker daemon`; no
colima, OrbStack, podman or lima either), and stages may not push, so the
`docker` CI job could not run. Nothing below is claimed as observed.

Written: `Dockerfile`, `.dockerignore`, `scripts/smoke-docker.sh`, the `docker`
job in `.github/workflows/ci.yml`, `docs/docker.md` (linked from the README).

The `docker` job (or `scripts/smoke-docker.sh` on a Linux Docker host) checks
every acceptance criterion except the documentation one: non-root start, tool
versions, Bubblewrap smoke (`user: toddler`, `private /tmp: [inside]`, run with
`--unshare-pid --proc --dev` like real runs), doctor Sandbox row with and
without the flags, image history and env free of secrets, `TODDLER_HOME` volume
surviving a restart, and doctor on a host-mounted checkout under the caller uid.

Note on the doctor row: Sandcastle's own probe only runs `bwrap --ro-bind / / true`,
so `checkSandbox` (src/sandbox.ts) now also runs bwrap with `--unshare-pid --dev
--proc`, making the row fail without `systempaths=unconfined` like real runs.
The Bubblewrap smoke step in the script still must pass before the three-flag
answer is accepted.

Checked without Docker:

- `npm test` passes (681 at last run), including a Linux unit test that
  `checkSandbox('linux', true)` appends the exact `docker run --security-opt ...`
  fix line the smoke depends on.
- `npm view` confirms `@anthropic-ai/claude-code@2.1.347` and `@openai/codex@0.177.4`.
- gh 2.74.0 and glab 1.60.0 release URLs return HTTP 200 for linux amd64/arm64,
  and the tarball paths match the Dockerfile extraction.

## Pinning of git, lsof and procps

The base image is pinned by digest (`node:22.18-bookworm-slim@sha256:752ea8a2...`,
fetched from the Docker Hub registry), fixing the Debian bookworm snapshot. The
apt packages install from the live bookworm repos, so security point releases
can still move them; exact `package=version` pins would break the build when
Debian retires old versions. The smoke script asserts the series instead: git
2.39.x, lsof 4.95, procps-ng 4.0.x (unverified: no daemon here to confirm the
version strings; the first CI run will).

## Re-check 2026-12-16 (round 8)

`docker info` again: `Cannot connect to the Docker daemon at unix:///var/run/docker.sock`
(client 28.0.4 only; no colima/OrbStack). The stage cannot push, so the `docker` CI job
cannot run either. The five unobserved criteria stay unobserved; nothing was fabricated.
To close them: run the `docker` job on `ubuntu-24.04` (or `scripts/smoke-docker.sh` on a
Linux Docker host) and paste the output under "CI output" below.

## Re-check 2026-12-16 (round 7)

`docker info` still fails (`Cannot connect to the Docker daemon at unix:///var/run/docker.sock`);
this macOS host has no daemon and the stage may not push, so neither the `docker` CI job nor
`scripts/smoke-docker.sh` could run. The review findings about unobserved Docker criteria
stay open for that reason; nothing was fabricated, and the flags-vs-profile verdict below is
still expected, not observed. Fixed the docs contradiction: the `docs/docker.md` example now
uses a bind mount (`$HOME/.toddler-docker`) with `--user`; a named volume is described only
for runs without `--user`.

## Re-check 2026-12-16 (round 6)

Still no Docker daemon here (`docker info`: `Cannot connect to the Docker daemon`), so
the proof is still not observed; nothing was fabricated. Fixed the root-uid finding:
`docs/docker.md` now uses `--user "$(stat -c %u:%g .)"` (checkout owner, never 0).
`scripts/smoke-docker.sh` still uses `id -u`; it runs as the unprivileged CI user.

## Re-check 2026-12-16

Review round 5 asked for observed output. Re-checked: `docker info` still fails
with `Cannot connect to the Docker daemon` on this macOS host (no colima,
OrbStack or podman), and stages may not push, so the `docker` CI job cannot
run. No output was fabricated. The proof remains outstanding until the job runs
on `ubuntu-24.04`.

## Flag proof (expected, not observed)

Documented set: `--security-opt seccomp=unconfined --security-opt
apparmor=unconfined --security-opt systempaths=unconfined`; no seccomp profile
file ships. Ubuntu 24.04 hosts probably also need
`kernel.apparmor_restrict_unprivileged_userns=0` (in the CI job and docs).
If the three flags fail on `ubuntu-24.04`, replace them with a profile file.

## CI output

Observed on GitHub Actions, run 49633564036, `docker` job (ubuntu-24.04),
commit 406385e. Only `docs/docker.md` and this file changed after that commit,
so the image and smoke script tested are the ones on the branch.

- Image built and named `toddler:ci`.
- Non-root: `user: toddler (uid 10001)`.
- Pinned tools: git 2.39.5, lsof 4.95.0, procps-ng 4.0.2, gh 2.74.0, glab 1.60.0,
  Claude Code 2.1.347, codex-cli 0.177.4, bubblewrap 0.8.0.
- Bubblewrap smoke with the documented flags: `private /tmp: [inside]`.
- `toddler doctor` sandbox row with the flags: `OK Sandbox: Bubblewrap available`.
- Doctor's Codex rows fail in CI: no Codex login is seeded into the container
  (`FAIL codex login`, `FAIL codex quota`). They are not part of the flags verdict.

Not observed in that run: the doctor sandbox row without the flags, the image
history and env scan, and the TODDLER_HOME volume restart check. The job printed
none of them before it reported success.

Flags-vs-profile verdict: the three documented flags work on ubuntu-24.04 for
the Bubblewrap smoke and the sandbox row. Whether they are needed (against a
seccomp profile file) is still unobserved.
