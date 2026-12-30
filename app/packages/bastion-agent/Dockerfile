# The compiler is pinned with the dev poller. The bundled program runs on
# both architectures, so only the runtime image needs a target platform.
FROM --platform=linux/amd64 registry.ombud.io/infrawrench/pog/compiler@sha256:c87308393de452be139193b5031db72984269177d2577dbbf2667d46c4e7272b AS compiler
FROM --platform=linux/amd64 node:24-trixie-slim AS builder
COPY --from=compiler /opt/pog /opt/pog
ENV POG_HOME=/opt/pog PATH="/opt/pog/bin:${PATH}"
WORKDIR /build/app/packages/bastion-agent
COPY app/packages/bastion-agent/package.json ./
# The policy uses std/regex. Resolve the exact RE2 implementation the
# pinned runtime specifies, without pulling the browser and editor SDKs.
RUN ESBUILD="$(npm pkg get devDependencies.esbuild | tr -d '"')" \
    && RE2="$(node -p "require('/opt/pog/runtime/ts/package.json').dependencies.re2js")" \
    && npm pkg delete devDependencies \
    && npm install --no-audit --no-fund "esbuild@${ESBUILD}" "re2js@${RE2}"
COPY pog/packages/api/src/bastion_policy.pog /build/pog/packages/api/src/
COPY app/packages/bastion-agent/scripts/build.sh ./scripts/
COPY app/packages/bastion-agent/src/ ./src/
RUN NODE_PATH="$PWD/node_modules" bash scripts/build.sh

FROM node:22-alpine
WORKDIR /app
LABEL org.opencontainers.image.title="Infrawrench Bastion Agent"
LABEL org.opencontainers.image.description="Outbound egress agent for Infrawrench accounts. Dials WSS to the backend; opens TCP streams on demand under an enforced allowlist."
LABEL org.opencontainers.image.source="https://github.com/Infrawrench/Infrawrench"
LABEL org.opencontainers.image.licenses="BUSL-1.1"

COPY --from=builder /build/app/packages/bastion-agent/dist/index.mjs /app/index.mjs

# Drop privileges — the agent only needs outbound network access.
USER node
ENTRYPOINT ["node", "/app/index.mjs"]
