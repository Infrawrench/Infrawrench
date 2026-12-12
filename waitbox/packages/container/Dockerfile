# syntax=docker/dockerfile:1.7
# Published to registry.infrawrench.com/waitbox-agent ($0 R2 egress).
# Shared identically by Waitbox's managed Cloudflare Containers runtime and
# customer self-hosted waitbox-runner deployments.

FROM --platform=$BUILDPLATFORM golang:1.24-bookworm AS supervisor-build
ARG TARGETARCH
WORKDIR /src/supervisor
COPY waitbox/packages/supervisor/go.mod ./
COPY waitbox/packages/supervisor/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/agent-supervisor ./cmd/agent-supervisor \
 && CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/git-credential-proxy ./cmd/git-credential-proxy

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git sqlite3 zstd tar gzip bash \
 && rm -rf /var/lib/apt/lists/*

# Install OpenCode CLI (pinned release tag overrideable via --build-arg)
ARG OPENCODE_VERSION=latest
RUN mkdir -p /workspace /var/lib/waitbox /run/secrets /etc/opencode \
 && chmod 0700 /run/secrets

COPY --from=supervisor-build /out/agent-supervisor /usr/local/bin/agent-supervisor
COPY --from=supervisor-build /out/git-credential-proxy /usr/local/bin/git-credential-proxy
COPY waitbox/packages/container/opencode.json /etc/opencode/opencode.json

# Wire Git to authenticate strictly via the wake-epoch PROXY_TOKEN helper;
# zero Git credentials are ever written to disk or .git/config.
RUN git config --system credential.helper "/usr/local/bin/git-credential-proxy" \
 && git config --system init.defaultBranch main \
 && git config --system safe.directory "*"

ENV OPENCODE_CONFIG=/etc/opencode/opencode.json \
    WAITBOX_WORKSPACE_DIR=/workspace \
    WAITBOX_SECRETS_DIR=/run/secrets \
    WAITBOX_OPENCODE_DB=/var/lib/waitbox/opencode.db \
    PROXY_BASE_URL=https://proxy.waitbox.io

WORKDIR /workspace
EXPOSE 4096 4097
ENTRYPOINT ["/usr/local/bin/agent-supervisor"]
