# Dev image for docker-compose.dev.yml. Web and github-watcher share it
# and run their tsx-watch `dev` scripts (compose overrides CMD per
# service). Source is baked in at build time and kept fresh at runtime by
# `docker compose watch` file sync, so this image trades size for a working
# in-container toolchain. Production images only contain the compiled program.

# 24 for ML-KEM in node:crypto (24.7+), which ssh2's post-quantum key exchange
# (patches/ssh2@1.17.0.patch) needs; on 22 SSH falls back to classical X25519.
ARG NODE_VERSION=24
FROM registry.ombud.io/infrawrench/pog/compiler@sha256:572b42834bb3190a938e6c84501596955156eaf9df6a00bc40519c3c5a9e50c7 AS compiler
FROM oven/bun:1.3.14-debian AS bun

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
# corepack picks up the pinned pnpm from the root package.json packageManager field
RUN corepack enable
WORKDIR /repo

# --- Prune the monorepo down to the two services' dependency subtree ---------
FROM base AS pruner
COPY . .
RUN pnpm dlx turbo@2 prune @infrawrench/web @infrawrench/github-watcher --docker

# --- Install (with devDependencies — tsx, vite, drizzle-kit live there) ------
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
# turbo prune only carries package dirs; the shared tsconfig every package
# extends lives at the repo root.
COPY tsconfig.base.json .
COPY pog.toml .
COPY pog/ pog/
RUN cd /opt/pog/runtime/ts && bun install --frozen-lockfile

# `turbo dev` dependsOn ^build, so warm the turbo cache for the workspace
# dependencies (ui, client-core, workflow-runtime, plugins…) now — container
# start then replays it instead of building 50+ packages on every `up`.
RUN pnpm exec turbo run build \
    --filter=@infrawrench/web^... \
    --filter=@infrawrench/github-watcher^...

ENV NODE_ENV=development
# Rebuild deps (turbo cache replay when nothing changed), then run the dev
# script DIRECTLY — not `turbo run dev`, whose strict env mode would strip
# undeclared variables (DATABASE_URL, WORKOS_*…) from the task process. Host
# dev never notices because env-loader reads web/.env inside the process; in
# these containers compose-provided env is the only source.
CMD ["sh", "-c", "pnpm exec turbo run build --filter=@infrawrench/web^... && pnpm --filter @infrawrench/web dev"]
