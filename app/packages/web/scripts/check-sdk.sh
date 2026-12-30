#!/usr/bin/env bash
# The pinned v0.1 compiler emits standalone imports for builds. Populate the
# same directory before its single-file test runner loads the test module.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=scripts/.pog_test_build
pog build scripts/generate-openapi.pog --platform node --out "$dir"
pog build scripts/spec-diff.pog --platform node --out "$dir"
node --no-warnings "$dir/generate-openapi.ts" --check
node --no-warnings "$dir/spec-diff.ts"
pog test scripts/sdk-checks.pog --target ts --platform node
