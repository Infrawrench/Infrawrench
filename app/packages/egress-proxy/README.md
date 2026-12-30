# Workflow egress and uptime probes

This Cloudflare Worker sends user-selected HTTP requests outside the application network. The [Pog handler](src/index.pog) validates each destination and enforces limits. [worker.mjs](src/worker.mjs) binds the compiled handler to the Workers runtime.

The [workflow host](../../../pog/packages/api/src/workflow_ai.pog), [chat web tools](../../../pog/packages/api/src/web_tools.pog), [monitors](../../../pog/packages/api/src/monitors.pog) and [status feeds](../../../pog/packages/api/src/status_feeds.pog) use the proxy. Keep provider API calls in their respective providers.

## Contract

`GET /health` is public. Send `Authorization: Bearer <PROXY_TOKEN>` and a JSON body for both POST endpoints.

- `POST /fetch` accepts `url`, `method`, `headers`, optional `bodyBase64`, `timeoutMs`, `maxBytes` and `redirect`. A successful response contains `response` with `status`, `statusText`, `url`, `headers`, `bodyBase64` and `redirected`. HTTP failures from upstream still carry its response. A proxy error contains `error.code` and `error.message`.
- `POST /probe` accepts `url`, `method` and `timeoutMs`. It measures time to response headers and discards the body. The result reports success, status and latency or a probe failure.

Each hop is validated. Fetches follow up to five redirects unless `redirect` is `manual`. A change of origin drops the outgoing authorization and cookie headers. Request bodies are limited to 4 MiB. The default response limit is 5 MiB and the maximum is 10 MiB. The Worker rejects oversized bodies. Fetches default to 30 seconds with a maximum of 120 seconds. Probes default to 10 seconds with a maximum of 60 seconds.

## Build and deploy

```sh
pnpm --filter @infrawrench/egress-proxy test
pnpm --filter @infrawrench/egress-proxy exec wrangler deploy --dry-run
```

[CI](../../../.infrawrench/ci/egress-proxy-deploy.yml) compiles the Worker on Linux, tests the resulting bundle, dry-runs pull requests and deploys from `main`. The custom domain is configured in `wrangler.jsonc`.

Rotate the Worker secret `PROXY_TOKEN` and the application setting `WORKFLOW_FETCH_PROXY_TOKEN` together. Set `WORKFLOW_FETCH_PROXY_URL=https://egress.infrawrench.com` in the shared application settings. With these settings absent, workflow fetches are unavailable and probes are disabled.
