# syntax=docker/dockerfile:1.7
# Published to registry.infrawrench.com/wakebox-runner ($0 R2 egress).
# Self-hosted BYO host daemon for running Wakebox agent containers on customer
# Linux hosts, VPCs, or Kubernetes.

FROM --platform=$BUILDPLATFORM golang:1.24-bookworm AS runner-build
ARG TARGETARCH
WORKDIR /src/runner
COPY wakebox/packages/runner/go.mod ./
COPY wakebox/packages/runner/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/wakebox-runner ./cmd/wakebox-runner

FROM alpine:3.21 AS runtime
RUN apk add --no-cache ca-certificates docker-cli
COPY --from=runner-build /out/wakebox-runner /usr/local/bin/wakebox-runner
ENTRYPOINT ["/usr/local/bin/wakebox-runner"]
