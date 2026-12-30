#!/usr/bin/env bash
# Build the same entry point for Node-only test jobs. This job has no DB credentials.
set -euo pipefail
source .infrawrench/ci/pog-env.sh
cd app/packages/web
bash scripts/check-db.sh
bun build scripts/.pog_build/migrate.ts --target node --external postgres --outfile scripts/.pog_build/migrate.mjs
node scripts/.pog_build/migrate.mjs check
