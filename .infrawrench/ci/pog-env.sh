#!/usr/bin/env bash
# Source this from a clean Linux job before compiling any Core entry point.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
# The dev poller pins a reviewed linux/amd64 compiler image and both runtimes.
image=$(awk '$4=="AS" && $5=="compiler" {print $3}' infra/docker/poller.dev.Dockerfile)
[[ "$image" =~ ^registry\.ombud\.io/infrawrench/pog/compiler@sha256:[0-9a-f]{64}$ ]]
# The Linux runner boots without systemd. Wait for its Docker daemon
# before pulling the compiler. Local installs use the host's Docker.
if command -v iwci-dockerd >/dev/null 2>&1; then
  iwci-dockerd
fi
container=$(docker create --platform linux/amd64 "$image" /unused)
trap 'docker rm "$container" >/dev/null; rm -r "$scratch"' EXIT
docker cp "$container:/opt/pog/." "$scratch"
export PATH="$scratch/bin:$PATH" POG_HOME="$scratch"
npm install --prefix "$scratch/tools" --no-save bun@1.3.14
export PATH="$scratch/tools/node_modules/.bin:$PATH"
(cd "$scratch/runtime/ts" && bun install --frozen-lockfile)
