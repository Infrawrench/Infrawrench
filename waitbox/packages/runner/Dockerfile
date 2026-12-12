# syntax=docker/dockerfile:1.7
# Published to registry.infrawrench.com/waitbox-runner ($0 R2 egress).
# Self-hosted BYO host daemon for running Waitbox agent containers on customer
# Linux hosts, VPCs, or Kubernetes.

FROM --platform=$BUILDPLATFORM golang:1.24-bookworm AS runner-build
ARG TARGETARCH
WORKDIR /src/runner
COPY waitbox/packages/runner/go.mod ./
COPY waitbox/packages/runner/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/waitbox-runner ./cmd/waitbox-runner

FROM alpine:3.21 AS runtime
RUN apk add --no-cache ca-certificates docker-cli
COPY --from=runner-build /out/waitbox-runner /usr/local/bin/waitbox-runner
ENTRYPOINT ["/usr/local/bin/waitbox-runner"]
