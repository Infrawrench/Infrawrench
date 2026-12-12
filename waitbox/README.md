# Waitbox (`waitbox.io`)

Addressable, long-lived **OpenCode** agent containers (`wb_...`) that sleep at `$0` idle compute and wake on demand.

## Packages

| Path                          | Package                           | Purpose                                                                                                                                                                                                                                                                                                    |
| :---------------------------- | :-------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `waitbox/packages/contract`   | `@infrawrench/waitbox-contract`   | Effect `HttpApi` v1 contract, schemas, and error classes (`effect` + `client-core` only)                                                                                                                                                                                                                   |
| `waitbox/packages/core`       | `@infrawrench/waitbox-core`       | Pure LLM & 75%-of-CF compute pricing, atomic budget math, BigInt Stripe meter carry-forward, sentence-buffered LLM streaming, timezone cron validation, MCP JSON Schema validation, Git Smart HTTP pkt-line parser, SSRF guard, wake-epoch `wbt_` tokens, streaming secret masker, memory prompt injection |
| `waitbox/packages/worker`     | `@infrawrench/waitbox-worker`     | Cloudflare Worker (`waitbox.io`, `api.waitbox.io`, `proxy.waitbox.io`, `connect.waitbox.io` + CF for SaaS custom domains), `AgentContainerDO` SQLite coordinator, WorkOS auth, LLM/MCP/Git/HTTP proxies, Stripe meter & alert queue consumers                                                              |
| `waitbox/packages/web`        | `@infrawrench/waitbox-web`        | Vite + React 19 + TanStack Router + TanStack Query + Tailwind v4 SPA for `waitbox.io` and White-Label Git Connect                                                                                                                                                                                          |
| `waitbox/packages/connect-js` | `@waitbox/connect-js`             | Drop-in popup launcher (`@waitbox/connect-js` & `@waitbox/connect-js/react`) for White-Label Git Connect                                                                                                                                                                                                   |
| `waitbox/packages/supervisor` | `agent-supervisor` (Go)           | PID 1 binary inside every microVM/container managing `opencode serve`, R2 `/workspace` + `opencode.db` sync, RAM-only `/run/secrets` tmpfs, cgroup v2 metrics, and `git-credential-proxy`                                                                                                                  |
| `waitbox/packages/container`  | `registry.ombud.io/waitbox/agent` | Shared OCI image with static virtual-provider `opencode.json`                                                                                                                                                                                                                                              |
| `waitbox/packages/runner`     | `waitbox-runner` (Go)             | Unified Firecracker + OCI host daemon powering both Waitbox's managed bare-metal fleet and customer BYO hosts/VPCs/K8s                                                                                                                                                                                     |

## Local Development & Verification

```sh
# Typecheck and test all TypeScript packages
pnpm turbo run typecheck test \
  --filter=@infrawrench/waitbox-core \
  --filter=@infrawrench/waitbox-contract \
  --filter=@infrawrench/waitbox-worker \
  --filter=@infrawrench/waitbox-web \
  --filter=@waitbox/connect-js

# Test Go runtime binaries
(cd waitbox/packages/supervisor && go vet ./... && go test -v ./...)
(cd waitbox/packages/runner && go vet ./... && go test -v ./...)

# Preview the web app locally
pnpm --filter @infrawrench/waitbox-web dev:mock

# Provision Cloudflare resources (dry-run first)
node infra/waitbox/setup.mjs --dry-run
```
