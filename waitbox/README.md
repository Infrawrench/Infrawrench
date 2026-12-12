# Waitbox (`waitbox.io`)

Addressable, long-lived agent containers (`wb_...`) that sleep at `$0` idle compute and wake on demand. Managed containers run on **Cloudflare Containers** (`AgentContainerDO` with `scheduling_policy: "durable_object"`), and customers can also **self-host** on their own Linux hosts, VPCs, or Kubernetes using `waitbox-runner` with the exact same OCI image and proxy protocol.

## Packages

| Path                          | Package                                  | Purpose                                                                                                                                                                                                                                                                                             |
| :---------------------------- | :--------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `waitbox/packages/contract`   | `@infrawrench/waitbox-contract`          | Effect `HttpApi` v1 contract, schemas, and error classes (`effect` + `client-core` only)                                                                                                                                                                                                            |
| `waitbox/packages/core`       | `@infrawrench/waitbox-core`              | Pure LLM & container compute pricing, atomic budget math, BigInt Stripe meter carry-forward, sentence-buffered LLM streaming, timezone cron validation, MCP JSON Schema validation, Git Smart HTTP pkt-line parser, SSRF guard, wake-epoch `wbt_` tokens, streaming secret masker, memory injection |
| `waitbox/packages/worker`     | `@infrawrench/waitbox-worker`            | Cloudflare Worker (`waitbox.io`, `api.waitbox.io`, `proxy.waitbox.io`, `connect.waitbox.io` + CF for SaaS custom domains), `AgentContainerDO` (SQLite + Cloudflare Containers `ctx.container`), WorkOS auth, LLM/MCP/Git/HTTP proxies, Stripe meter & alert queue consumers                         |
| `waitbox/packages/web`        | `@infrawrench/waitbox-web`               | Vite + React 19 + TanStack Router + TanStack Query + Tailwind v4 SPA for `waitbox.io` and White-Label Git Connect                                                                                                                                                                                   |
| `waitbox/packages/connect-js` | `@waitbox/connect-js`                    | Drop-in popup launcher (`@waitbox/connect-js` & `@waitbox/connect-js/react`) for White-Label Git Connect                                                                                                                                                                                            |
| `waitbox/packages/supervisor` | `agent-supervisor` (Go)                  | PID 1 binary inside every container managing the agent server, R2 `/workspace` + session state sync, RAM-only `/run/secrets` tmpfs, cgroup v2 metrics, and `git-credential-proxy`                                                                                                                   |
| `waitbox/packages/container`  | `registry.infrawrench.com/waitbox-agent` | Shared OCI image built & pushed by CI (amd64 + arm64), used by both managed Cloudflare Containers and self-hosted `waitbox-runner`                                                                                                                                                                  |
| `waitbox/packages/runner`     | `waitbox-runner` (Go)                    | Self-hosting / BYO host daemon (OCI/Docker & optional Linux Firecracker) for customer hosts, VPCs, and Kubernetes (`deploy/docker-compose.yml`)                                                                                                                                                     |

## Self-Hosting (`waitbox-runner`)

To run agent containers on your own infrastructure (`$0` Waitbox compute, same Credential Proxy, MCP tools, Git Connect, and centralized memories):

1. Mint an enrollment token via `POST https://api.waitbox.io/v1/runners/tokens`.
2. Start `waitbox-runner` on your Linux host, VPC, or Kubernetes cluster using `waitbox/packages/runner/deploy/docker-compose.yml` (default `oci` backend using Docker/Podman, or `--backend=firecracker` on KVM hosts).
3. Create agents with `"runtimeMode": "byo_runner"` and your `runnerId`.

## Local Development & Verification

```sh
# Build shared client-core, then typecheck, build, and test all Waitbox packages
pnpm exec turbo run build --filter=@infrawrench/client-core --output-logs=errors-only
pnpm --filter @infrawrench/waitbox-core run typecheck && pnpm --filter @infrawrench/waitbox-core run test
pnpm --filter @infrawrench/waitbox-contract run typecheck && pnpm --filter @infrawrench/waitbox-contract run test
pnpm --filter @waitbox/connect-js run typecheck && pnpm --filter @waitbox/connect-js run test
pnpm --filter @infrawrench/waitbox-web run build && pnpm --filter @infrawrench/waitbox-web run typecheck && pnpm --filter @infrawrench/waitbox-web run test
pnpm --filter @infrawrench/waitbox-worker run typecheck && pnpm --filter @infrawrench/waitbox-worker run test && pnpm --filter @infrawrench/waitbox-worker run bundle

# Test Go runtime binaries (supervisor + self-hosted runner)
(cd waitbox/packages/supervisor && go vet ./... && go test -v ./...)
(cd waitbox/packages/runner && go vet ./... && go test -v ./...)

# Preview the web app locally
pnpm --filter @infrawrench/waitbox-web dev:mock

# Provision Cloudflare resources (dry-run first)
node infra/waitbox/setup.mjs --dry-run
```
