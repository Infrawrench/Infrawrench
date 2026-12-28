# Only the native binary enters the runtime image. It also runs each workflow
# as a separate process with a clean environment and a private QuickJS heap.
FROM ubuntu:24.04
# The base tag can predate Ubuntu's security updates for preinstalled packages.
RUN export DEBIAN_FRONTEND=noninteractive \
    && apt-get -o APT::Update::Error-Mode=any update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates libssl3t64 libsqlite3-0 libgcc-s1 tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chmod=755 pog-poller /app/pog-poller
RUN ldd /app/pog-poller > /tmp/libs && ! grep 'not found' /tmp/libs && rm /tmp/libs \
    && ! command -v node && ! command -v bun
USER 1000:1000
ENTRYPOINT ["/app/pog-poller"]
