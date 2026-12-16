# Running toddler in Docker

The image (see `Dockerfile`) holds Node 22, git, Bubblewrap, procps, lsof, `gh`, `glab`, and
`claude` and `codex` at pinned versions (build arguments `CLAUDE_VERSION`, `CODEX_VERSION`,
`GH_VERSION`, `GLAB_VERSION`). It runs as the non-root user `toddler` with
`TODDLER_LOGIN=server` and `TODDLER_HOME=/home/toddler/.toddler`, a volume.

```sh
docker build -t toddler .
mkdir -p "$HOME/.toddler-docker"
docker run --rm -it \
  --security-opt seccomp=unconfined \
  --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined \
  -v "$HOME/.toddler-docker":/home/toddler/.toddler \
  --user "$(stat -c %u:%g .)" \
  -v "$PWD":/work \
  -e GH_TOKEN \
  toddler doctor
```

Run it inside a git checkout mounted at `/work`; toddler never clones. `--user` makes the
container write `.sandcastle/` and worktrees in the mount as the checkout's owner (the image's
own user is uid 10001, which usually differs). Home and `TODDLER_HOME` are world-writable and git
trusts `/work`, so any uid works. Use the checkout owner's uid (`stat -c %u:%g .`; on macOS `stat -f %u:%g .`), never `$(id -u)` and never 0: when docker
runs as root, `id -u` is 0 and toddler would run as root in the container. If root owns the
checkout, `chown` it to an unprivileged user or omit `--user` (the image's `toddler` user,
uid 10001). The example keeps state in a bind mount you own
(`$HOME/.toddler-docker`) rather than a fresh named volume, which Docker may create owned by
another uid. Without `--user` the image's own user is used and a named volume
(`-v toddler-home:/home/toddler/.toddler`) works.

## Why the three `--security-opt` flags

Bubblewrap needs unprivileged user namespaces and mounts its own `/proc`. Docker's defaults
can block that in three places:

- `seccomp=unconfined`: a default seccomp profile can refuse `unshare`/`clone` with
  `CLONE_NEWUSER` for non-root users.
- `apparmor=unconfined`: the default AppArmor profile (and Ubuntu 24.04's
  restriction on user namespaces) denies the mounts Bubblewrap makes.
- `systempaths=unconfined`: unmasks `/proc`, which Docker masks and read-only-binds, so
  Bubblewrap can mount a fresh `/proc`.

Without them `toddler doctor` prints `FAIL Sandbox: …` with the fix. The container is still
bounded by Docker itself, and the agent runs inside Bubblewrap within it. The three flags are
enough, so no seccomp profile file ships: `scripts/smoke-docker.sh` passes with them on GitHub's
`ubuntu-24.04` runner (amd64, with the host setting below) and on Docker Desktop for Mac (arm64).
Hosts differ in which of the three they need. The Docker Desktop tried runs no AppArmor and
reports its default seccomp profile as unconfined (`docker info`), so only
`systempaths=unconfined` mattered there. Pass all three anyway, so one command works on every
host. A narrower custom seccomp profile is a later tightening, not a requirement. The `docker`
job in `.github/workflows/ci.yml` runs the smoke script on every pull request.

## Ubuntu 24.04+ hosts

The flags are likely not enough there: the host's `kernel.apparmor_restrict_unprivileged_userns=1`
also applies to the now-unconfined container process. The CI `docker` job sets the host setting
before its smoke, so the flags alone have not been tried on such a host. Run
`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` on the host (or give `bwrap`
an AppArmor allowance). The CI `docker` job does the former.

## Secrets

Pass a secret only by name, `-e NAME` (docker reads the value from your shell), or with
`--env-file path` (keep the file `0600` and untracked). Never `-e NAME=value`: it lands in
shell history and the process list. Never put a secret in a `Dockerfile`, a `--build-arg`, an
`ENV` or any image layer; the CI smoke checks `docker history` and the image environment for
that. The image holds no credentials. Logins live in the `TODDLER_HOME` volume or arrive as
environment variables or `*_FILE` paths.

## State

Everything toddler keeps for the machine lives under `TODDLER_HOME`. Mount a volume there
(`-v "$HOME/.toddler-docker":/home/toddler/.toddler`, or a named volume without `--user`) and it survives a container restart; without a
volume it goes with the container.
