# docker build -f pog/poller.Dockerfile pog/dist/server
FROM node:24-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN test -f api.mjs && test -f workflow-runner.mjs && test -f release && test ! -e web
USER node
CMD ["node", "server.mjs"]
