#!/usr/bin/env bash
# Extract the exact v0.1 CI artifact, including both runtimes. No second
# checkout and no building an unreviewed moving branch during a deployment.
set -euo pipefail
[[ "${POG_COMPILER_DIGEST:-}" =~ ^sha256:[0-9a-f]{64}$ ]] || {
  echo 'Set POG_COMPILER_DIGEST to the digest from the Pog v0.1 publish job.' >&2
  exit 1
}
root="${RUNNER_TEMP:?}/pog-v0.1"
mkdir "$root"
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d)
cleanup() {
  if [[ -n "${container:-}" ]]; then docker rm "$container" >/dev/null; fi
  rm -r "$DOCKER_CONFIG"
}
trap cleanup EXIT
if [[ -n "${POG_REGISTRY_READ_TOKEN:-}" ]]; then
  printf '%s' "$POG_REGISTRY_READ_TOKEN" | docker login registry.ombud.io -u ci --password-stdin
fi
unset POG_REGISTRY_READ_TOKEN
image="registry.ombud.io/infrawrench/pog/compiler:v0.1@$POG_COMPILER_DIGEST"
docker pull --platform linux/amd64 "$image"
container=$(docker create "$image" /unused)
docker cp "$container:/opt/pog/." "$root"
[[ "$(cat "$root/VERSION")" == v0.1 && -x "$root/bin/pog" ]] || exit 1
[[ "$("$root/bin/pog" --version)" =~ ^pog\ 0\.1\.[0-9]+$ ]] || exit 1
revision=$(cat "$root/REVISION")
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || exit 1
echo "Using Pog v0.1 from $revision"
channel=$(sed -n 's/^channel = "\([0-9.]*\)"$/\1/p' "$root/rust-toolchain.toml")
[[ "$channel" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
rustup toolchain install "$channel" --profile minimal --no-self-update
echo "RUSTUP_TOOLCHAIN=$channel" >>"$GITHUB_ENV"
echo "POG_HOME=$root" >>"$GITHUB_ENV"
echo "$root/bin" >>"$GITHUB_PATH"
(cd "$root/runtime/ts" && bun install --frozen-lockfile)
