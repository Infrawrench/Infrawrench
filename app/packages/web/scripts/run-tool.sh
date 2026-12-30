#!/usr/bin/env bash
# Keep package commands usable with both a source install and the Linux
# compiler pinned in the development image. The pin predates "run --".
set -euo pipefail
cd "$(dirname "$0")/.."
tool="scripts/$1.pog"
shift
# Probe before executing the program. Never retry a failed migration.
if pog run --help >/dev/null 2>&1; then
  exec pog run "$tool" --platform node -- "$@"
fi
pog build "$tool" --platform node --out scripts/.pog_build
exec node --no-warnings "scripts/.pog_build/$(basename "$tool" .pog).ts" "$@"
