#!/usr/bin/env bash
# Proves the toddler image: non-root, pinned tools, Bubblewrap with and without the
# documented docker flags, no secret in the image, state surviving a restart.
# Each check prints what it observed, so the job log shows that every check ran.
# Usage: scripts/smoke-docker.sh [image]   (default: toddler:ci)
set -euo pipefail
IMAGE="${1:-toddler:ci}"
# git refuses to commit (toddler init) without an identity, and --user uids have no passwd entry.
GITID=(-e GIT_AUTHOR_NAME=smoke -e GIT_AUTHOR_EMAIL=smoke@example.invalid -e GIT_COMMITTER_NAME=smoke -e GIT_COMMITTER_EMAIL=smoke@example.invalid)
FLAGS=(--security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined)

echo "== non-root"
UID_IN=$(docker run --rm --entrypoint id "$IMAGE" -u)
echo "uid: $UID_IN"
test "$UID_IN" != 0

echo "== pinned tools"
docker run --rm --entrypoint sh "$IMAGE" -c '
  git --version; lsof -v 2>&1 | head -2; ps --version; gh --version | head -1; glab --version | head -1
  claude --version; codex --version; bwrap --version' | tee /tmp/tools.txt
# Each pinned ARG in the Dockerfile must appear in the tools' version output.
for v in $(sed -n 's/^ARG \([A-Z]*_VERSION\)=\(.*\)$/\2/p' "$(dirname "$0")/../Dockerfile"); do
  grep -qF "$v" /tmp/tools.txt || { echo "pinned version $v not found in tool output"; exit 1; }
done

# git, lsof and procps come from Debian bookworm via the digest-pinned base image; assert their series.
grep -qE '^git version 2\.39\.' /tmp/tools.txt || { echo "unexpected git series"; exit 1; }
grep -qE 'revision: +4\.95' /tmp/tools.txt || { echo "unexpected lsof series"; exit 1; }
grep -qE 'procps-ng 4\.0\.' /tmp/tools.txt || { echo "unexpected procps series"; exit 1; }

echo "== Bubblewrap smoke (documented flags)"
SMOKE=$(docker run --rm "${FLAGS[@]}" --entrypoint bwrap "$IMAGE" \
  --unshare-user --unshare-pid --ro-bind / / --tmpfs /tmp --dev /dev --proc /proc \
  sh -c 'echo "user: $(id -un) (uid $(id -u))"; touch /tmp/inside; echo "private /tmp: [$(ls /tmp)]"')
echo "$SMOKE"
echo "$SMOKE" | grep -qF 'user: toddler'
echo "$SMOKE" | grep -qF 'private /tmp: [inside]'

REPO='git init -q . && toddler init >/dev/null'
echo "== doctor sandbox row with the flags"
docker run --rm "${GITID[@]}" "${FLAGS[@]}" --entrypoint sh "$IMAGE" -c "$REPO && toddler doctor" | tee /tmp/doctor-with.txt || true
grep -q '^OK   Sandbox' /tmp/doctor-with.txt

echo "== doctor sandbox row without the flags (must fail with the fix)"
docker run --rm "${GITID[@]}" --entrypoint sh "$IMAGE" -c "$REPO && toddler doctor" | tee /tmp/doctor-without.txt || true
grep '^FAIL Sandbox' /tmp/doctor-without.txt
grep -qF 'docker run --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined' /tmp/doctor-without.txt

echo "== host-mounted checkout owned by another uid (--user)"
HOSTREPO=$(mktemp -d)
git init -q "$HOSTREPO" && git -C "$HOSTREPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
chmod -R a+rwX "$HOSTREPO"
docker run --rm "${GITID[@]}" "${FLAGS[@]}" --user "$(id -u):$(id -g)" -v "$HOSTREPO":/work -v toddler-smoke-uid:/home/toddler/.toddler \
  --entrypoint sh "$IMAGE" -c 'git status --short && toddler init >/dev/null && toddler doctor' | tee /tmp/doctor-mounted.txt || true
grep -q '^OK   Sandbox' /tmp/doctor-mounted.txt
docker volume rm toddler-smoke-uid >/dev/null
rm -rf "$HOSTREPO"

echo "== image history holds no secret"
docker history --no-trunc "$IMAGE" | tee /tmp/history.txt
if grep -Eiq '(token|secret|password|api[_-]?key)=' /tmp/history.txt; then echo "secret-looking text in history"; exit 1; fi
docker image inspect "$IMAGE" --format '{{json .Config.Env}}' | tee /tmp/image-env.txt
if grep -Eiq 'token|secret|password|key' /tmp/image-env.txt; then echo "secret-looking image env"; exit 1; fi
echo "no secret-looking text in the history or the image env"

echo "== TODDLER_HOME survives a restart"
docker volume create toddler-smoke >/dev/null
docker run --rm -v toddler-smoke:/home/toddler/.toddler --entrypoint sh "$IMAGE" -c 'echo kept > "$TODDLER_HOME/marker"'
KEPT=$(docker run --rm -v toddler-smoke:/home/toddler/.toddler --entrypoint sh "$IMAGE" -c 'cat "$TODDLER_HOME/marker"')
echo "marker after restart: $KEPT"
test "$KEPT" = kept
docker volume rm toddler-smoke >/dev/null
echo "all docker checks passed"
