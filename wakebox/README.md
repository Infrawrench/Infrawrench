# Wakebox (`wakebox.io`)

Addressable, long-lived agent containers (`wb_...`) that sleep at `$0` idle compute and wake on demand. Managed containers run on **Cloudflare Containers** (`AgentContainerDO` with `scheduling_policy: "durable_object"`), and customers can also **self-host** on their own Linux hosts, VPCs, or Kubernetes using `wakebox-runner` with the exact same OCI image and proxy protocol.

## Packages

| Path                          | Package                                  | Purpose                                                                                                                                                                                                                                                                                             |
| :---------------------------- | :--------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wakebox/packages/contract`   | `@infrawrench/wakebox-contract`          | Effect `HttpApi` v1 contract, schemas, and error classes (`effect` + `client-core` only)                                                                                                                                                                                                            |
| `wakebox/packages/core`       | `@infrawrench/wakebox-core`              | Pure LLM & container compute pricing, atomic budget math, BigInt Stripe meter carry-forward, sentence-buffered LLM streaming, timezone cron validation, MCP JSON Schema validation, Git Smart HTTP pkt-line parser, SSRF guard, wake-epoch `wbt_` tokens, streaming secret masker, memory injection |
| `wakebox/packages/worker`     | `@infrawrench/wakebox-worker`            | Cloudflare Worker (`wakebox.io`, `api.wakebox.io`, `proxy.wakebox.io`, `connect.wakebox.io` + CF for SaaS custom domains), `AgentContainerDO` (SQLite + Cloudflare Containers `ctx.container`), WorkOS auth, LLM/MCP/Git/HTTP proxies, Stripe meter & alert queue consumers                         |
| `wakebox/packages/web`        | `@infrawrench/wakebox-web`               | Vite + React 19 + TanStack Router + TanStack Query + Tailwind v4 SPA for `wakebox.io` and White-Label Git Connect                                                                                                                                                                                   |
| `wakebox/packages/connect-js` | `@wakebox/connect-js`                    | Drop-in popup launcher (`@wakebox/connect-js` & `@wakebox/connect-js/react`) for White-Label Git Connect                                                                                                                                                                                            |
| `wakebox/packages/supervisor` | `agent-supervisor` (Go)                  | PID 1 binary inside every container managing the agent server, R2 `/workspace` + session state sync, RAM-only `/run/secrets` tmpfs, cgroup v2 metrics, and `git-credential-proxy`                                                                                                                   |
| `wakebox/packages/container`  | `registry.infrawrench.com/wakebox-agent` | Shared OCI image built & pushed by CI (amd64 + arm64), used by both managed Cloudflare Containers and self-hosted `wakebox-runner`                                                                                                                                                                  |
| `wakebox/packages/runner`     | `wakebox-runner` (Go)                    | Self-hosting / BYO host daemon (OCI/Docker & optional Linux Firecracker) for customer hosts, VPCs, and Kubernetes (`deploy/docker-compose.yml`)                                                                                                                                                     |

## Self-Hosting (`wakebox-runner`)

To run agent containers on your own infrastructure (`$0` Wakebox compute, same Credential Proxy, MCP tools, Git Connect, and centralized memories):

1. Mint an enrollment token via `POST https://api.wakebox.io/v1/runners/tokens`.
2. Start `wakebox-runner` on your Linux host, VPC, or Kubernetes cluster using `wakebox/packages/runner/deploy/docker-compose.yml` (default `oci` backend using Docker/Podman, or `--backend=firecracker` on KVM hosts).
3. Create agents with `"runtimeMode": "byo_runner"` and your `runnerId`.

## Local Development & Verification

```sh
# Build shared client-core, then typecheck, build, and test all Wakebox packages
pnpm exec turbo run build --filter=@infrawrench/client-core --output-logs=errors-only
pnpm --filter @infrawrench/wakebox-core run typecheck && pnpm --filter @infrawrench/wakebox-core run test
pnpm --filter @infrawrench/wakebox-contract run typecheck && pnpm --filter @infrawrench/wakebox-contract run test
pnpm --filter @wakebox/connect-js run typecheck && pnpm --filter @wakebox/connect-js run test
pnpm --filter @infrawrench/wakebox-web run build && pnpm --filter @infrawrench/wakebox-web run typecheck && pnpm --filter @infrawrench/wakebox-web run test
pnpm --filter @infrawrench/wakebox-worker run typecheck && pnpm --filter @infrawrench/wakebox-worker run test && pnpm --filter @infrawrench/wakebox-worker run bundle

# Test Go runtime binaries (supervisor + self-hosted runner)
(cd wakebox/packages/supervisor && go vet ./... && go test -v ./...)
(cd wakebox/packages/runner && go vet ./... && go test -v ./...)

# Preview the web app locally
pnpm --filter @infrawrench/wakebox-web dev:mock

# Provision Cloudflare resources (dry-run first)
node infra/wakebox/setup.mjs --dry-run
```
