#!/usr/bin/env bash
# Bundle the Pog module and its runtime before handing it to workerd.
set -euo pipefail
cd "$(dirname "$0")/.."
pog build src/index.pog --platform node --out .pog_build
bun build src/worker.mjs --external pg --target browser --outfile dist/worker.mjs
