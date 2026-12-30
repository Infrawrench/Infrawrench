#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pog test src/db/checks.pog --target ts
pog build scripts/migrate.pog --platform node --out scripts/.pog_build
node --no-warnings scripts/.pog_build/migrate.ts check
node --test scripts/migrate.test.mjs
