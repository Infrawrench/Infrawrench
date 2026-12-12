#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
IMAGE="${WAITBOX_AGENT_IMAGE:-registry.infrawrench.com/waitbox-agent:latest}"

docker build \
  -f "${ROOT_DIR}/waitbox/packages/container/Dockerfile" \
  -t "${IMAGE}" \
  "${ROOT_DIR}"

if [[ "${PUSH:-0}" == "1" ]]; then
  docker push "${IMAGE}"
fi
