#!/usr/bin/env bash
# Run from the workspace root with the pinned compiler, Bun and Node.
set -euo pipefail
node pog/scripts/link-dependencies.mjs
node pog/scripts/generate-plugins.mjs --check
pog test .
pog test pog/apps/desktop/src/telemetry.pog --target ts
pnpm --filter @infrawrench/web db:check
pnpm --filter @infrawrench/web test:sdk
pnpm --filter @infrawrench/web generate:sdk -- --list
pnpm --filter @infrawrench/bastion-agent test
pnpm --filter @infrawrench/cli test
pnpm --filter @infrawrench/cli build
pnpm --filter @infrawrench/cli pack:cli
pog workspace build . --filter @infrawrench/pog-web --target ts --platform web --force
node --experimental-vm-modules --test pog/scripts/check-web-session.mjs
pog workspace build . --filter @infrawrench/pog-api-app --target ts --force
node pog/scripts/package-server.mjs
# The isolated server workspaces must resolve their own dependencies before deployment.
node pog/scripts/build-native.mjs lambda
node pog/scripts/build-native.mjs poller --with-checks
bun test ./pog/production ./pog/scripts/catalog.test.mjs ./pog/scripts/session-runner.test.mjs
