# The Ship server: API, web app, sessions and background work in one image.
# Build it from the packaged server, not from the repository:
#   shipc build . && node scripts/package-server.mjs
#   docker build -f server.Dockerfile dist/server
#
# INFRAWRENCH_POLLER chooses the role: unset does everything, "off" serves
# requests only, "only" runs just the background work.
ARG NODE_VERSION=24

# node-pty has no Linux build of its own. Shell sessions need it.
FROM node:${NODE_VERSION}-bookworm AS terminal
WORKDIR /pty
RUN npm install --no-audit --no-fund --no-package-lock node-pty@1.1.0

FROM node:${NODE_VERSION}-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    INFRAWRENCH_WEB_ROOT=/app/web \
    INFRAWRENCH_WORKFLOW_RUNNER=/app/workflow-runner.mjs \
    INFRAWRENCH_WORKFLOW_RUNTIME=node
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node . .
COPY --from=terminal --chown=node:node /pty/node_modules ./node_modules
# uid 1000, as the other services run.
USER node
EXPOSE 3000
# Not through npm: Node itself has to receive the stop signal.
CMD ["node", "server.mjs"]
