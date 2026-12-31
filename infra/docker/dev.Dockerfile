# Dev image for docker-compose.dev.yml. Source is baked in and refreshed
# by Compose watch. This image trades size for a working
# in-container toolchain. Production images only contain the compiled program.

# 24 for ML-KEM in node:crypto (24.7+), which ssh2's post-quantum key exchange
# (patches/ssh2@1.17.0.patch) needs; on 22 SSH falls back to classical X25519.
ARG NODE_VERSION=24
FROM --platform=linux/amd64 registry.ombud.io/infrawrench/pog/compiler@sha256:7f031b282ff3ed37aa39b34e8d53363aefc3a11c5494adc133725bb06e234ede AS compiler
FROM oven/bun:1.3.14-debian AS bun

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
# corepack picks up the pinned pnpm from the root package.json packageManager field
RUN corepack enable
WORKDIR /repo

# --- Prune the monorepo down to the web dependency subtree ---------
FROM base AS pruner
COPY . .
RUN pnpm dlx turbo@2.10.9 prune @infrawrench/web --docker

# --- Install (with devDependencies — tsx and drizzle-kit live there) ------
FROM base AS dev
COPY --from=compiler /opt/pog /opt/pog
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV POG_HOME=/opt/pog PATH="/opt/pog/bin:${PATH}"
# Toolchain for native modules (ssh2's optional cpu-features, etc.)
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Lockfile + package.json skeleton first so the install layer caches across
# source-only changes.
COPY --from=pruner /repo/out/json/ .
RUN pnpm install --frozen-lockfile

COPY --from=pruner /repo/out/full/ .
# Pog discovers every member in the root manifest, including CLI sources
# outside the pruned web dependency graph.
COPY tsconfig.base.json pog.toml ./
COPY pog/ pog/
COPY app/packages/cli/pog.toml app/packages/cli/
COPY app/packages/cli/src/ app/packages/cli/src/
RUN cd /opt/pog/runtime/ts && bun install --frozen-lockfile
RUN node pog/scripts/link-dependencies.mjs && pog workspace list .

ENV NODE_ENV=development
# Let Compose pass DATABASE_URL and WORKOS_* through to the web process.
CMD ["pnpm", "--filter", "@infrawrench/web", "dev"]
