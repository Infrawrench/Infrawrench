#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
IMAGE="${WAKEBOX_AGENT_IMAGE:-registry.infrawrench.com/wakebox-agent:latest}"

docker build \
  -f "${ROOT_DIR}/wakebox/packages/container/Dockerfile" \
  -t "${IMAGE}" \
  "${ROOT_DIR}"

if [[ "${PUSH:-0}" == "1" ]]; then
  docker push "${IMAGE}"
fi
