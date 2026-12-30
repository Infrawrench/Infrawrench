#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Standalone Pog imports resolve within the entry point's directory. Stage
# the same policy source the API compiles, including in the container build.
mkdir -p .pog_build/source
cp src/*.pog ../../../pog/packages/api/src/bastion_policy.pog .pog_build/source/
pog build .pog_build/source/index.pog --platform node --out .pog_build
node_modules/.bin/esbuild src/entry.mjs --bundle --platform=node --target=node22 \
  --format=esm --outfile=dist/index.mjs \
  --banner:js="import{createRequire as bannerCreateRequire}from'node:module';const require=bannerCreateRequire(import.meta.url);"
node --check dist/index.mjs
