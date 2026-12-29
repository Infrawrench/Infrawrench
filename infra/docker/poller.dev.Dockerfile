# The published compiler runs on amd64. Only code generation needs emulation
# on Apple Silicon. Cargo and the scheduler run on the host platform.
FROM --platform=linux/amd64 registry.ombud.io/infrawrench/pog/compiler@sha256:f86fc5dd0224235ac8cc8641667ec6ccaa18e86d8bc424a9f0da0c95408d0e95 AS compiler
FROM --platform=linux/amd64 oven/bun:1.3.14-debian AS generate
COPY --from=compiler /opt/pog /opt/pog
ENV PATH="/opt/pog/bin:${PATH}" POG_HOME=/opt/pog
WORKDIR /src
COPY pog/scripts/build-native.mjs pog/scripts/
COPY pog/production/lambda/Cargo.lock pog/production/lambda/
COPY pog/production/poller pog/production/poller
COPY pog/apps/api/src/services.pog pog/apps/api/src/
COPY pog/packages pog/packages
COPY app/packages/workflow-runtime/src app/packages/workflow-runtime/src
RUN bun pog/scripts/build-native.mjs poller

FROM rust:1.100.1-bookworm AS build
WORKDIR /src
COPY --from=generate /src/pog/dist/poller/workspace/dist/ ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/target \
    CARGO_TARGET_DIR=/target CARGO_BUILD_JOBS=2 CARGO_PROFILE_DEV_DEBUG=0 \
    cargo build --locked --manifest-path infrawrench__pog-poller/.pog-native/main.rs/Cargo.toml \
    && install -m 755 /target/debug/pog_native /pog-poller

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 libsqlite3-0 tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /pog-poller /app/pog-poller
USER 1000:1000
ENTRYPOINT ["/app/pog-poller"]
