# Infrawrench

Manage cloud infrastructure and your own servers from a shared workspace.

- **Desktop** is a native macOS client built from Pog and Rust. It supports a local workspace and connects to [Infrawrench Cloud](https://app.infrawrench.com). The v3 build is local only.
- **Web** runs the [Pog app](./pog/README.md) on Cloudflare Workers, a Rust Lambda and a stateful session server. WorkOS handles sign-in and Neon stores application data.
- **Mobile** uses Expo for iOS and Android. It connects to the same HTTP API for dashboards, resource browsing, chat, SSH and push notifications.
- **CLI** runs as a standalone command with a terminal dashboard, text tables and JSON output.

## What it does

Connect provider accounts once, then browse and edit every resource behind them from one place — with the things a provider console makes you leave for:

- **Consoles** — SSH terminals and jumpboxes, SQL editors, Redis/Memcached KV consoles, SFTP and object-storage file browsers, Docker controls.
- **Costs** — cross-provider spend, budgets and threshold alerts.
- **Dashboards** — resource metrics and charts, on the desktop, web and mobile.
- **AI** — chat and agents over your infrastructure, plus a hosted [MCP server](./app/packages/website/src/content/docs/features/mcp.md) at `/api/mcp` for Claude Desktop, Cursor, or any other MCP client.
- **Workflows** — TypeScript automations run in a QuickJS-WASM sandbox, triggered on a cron, a git push, or by hand.
- **Alerts** — mobile push, Slack, and phone paging on sync failures, budget breaches and workflow pages.

## Plugins

Pog implements the provider runtime under [`pog/packages/providers`](./pog/packages/providers). Keep each provider's calls, credentials and resource types in its plugin. The [catalog generator](./pog/scripts/generate-plugins.mjs) checks the provider names against the metadata in `app/packages/server-core/src/plugin-registry-edge.gen.json`.

The GitHub watcher runs Git-triggered workflows through the TypeScript plugins in [`plugin-architecture/packages`](./plugin-architecture/packages). The OpenAPI generator uses the same registry. Mobile and the CLI also use the shared `plugin-base` contract.

## Repo layout

```
infrawrench/
├── plugin-architecture/packages/   # plugin-base and provider plugins,
│                                   # plus shared sftp-host and ssh-tunnel-core
├── app/packages/
│   ├── cli/                # Standalone Node CLI and packaging scripts
│   ├── web/                # Pog browser adapters, migrations, pricing sync and SDKs
│   ├── mobile/             # Expo iOS/Android app
│   ├── ui/                 # Shared CSS theme for Ombud and Wakebox
│   ├── client-core/        # host-agnostic cloud client — tokens, fetch, SSE, chat, push
│   ├── server-core/        # db, schema, plugin loader, sync (shared by the backend services)
│   ├── workflow-runtime/   # QuickJS-WASM workflow sandbox and host bridge
│   ├── github-watcher/     # polls GitHub App installs, fires git-triggered workflows
│   ├── bastion-agent/      # self-hosted agent that dials out, so calls exit your own IP
│   ├── egress-proxy/       # Cloudflare Worker running workflow fetch() off-cluster
│   ├── telemetry/          # Cloudflare Worker for anonymous desktop pings
│   └── website/            # Astro landing site + docs
├── pog/                    # Pog apps, API and native Rust scheduler
├── infra/                  # Terraform, k8s manifests, service Dockerfile, container registry
└── patches/                # pnpm patchedDependencies
```

pnpm workspaces + Turborepo. All cross-package references use `workspace:*`.

## Getting started

Use Node 24, the pinned pnpm version and [Pog v0.1 with Bun](./pog/README.md) for web development.

```bash
pnpm install
pnpm dev          # run all apps in dev
pnpm build        # build everything
pnpm typecheck
pnpm test
pnpm lint
pnpm format       # prettier --write .
```

To run a single app:

```bash
pog workspace run @infrawrench/pog-desktop . --force
pnpm --filter @infrawrench/web dev
pnpm --filter @infrawrench/mobile dev      # Expo; add ios / android to build natively
pnpm --filter @infrawrench/website dev
```

### Cloud stack in Docker Compose

The whole server-side stack (web, poller, github-watcher, Postgres, [WorkOS emulator](https://github.com/workos/emulate)) can run containerized with hot reload — no WorkOS account or `.env` needed:

```bash
docker compose -f docker-compose.dev.yml watch
```

Then open http://localhost:3000 and log in as `dev@infrawrench.local` / `devpassword1!` (seeded in `infra/docker/workos-emulate/seed.yaml`). Migrations run automatically on `up`. The web app and GitHub watcher reload on source edits. Changes to the [scheduler](pog/README.md#production-scheduler) rebuild its Rust binary. The first build downloads the Pog compiler and compiles the locked Cargo dependencies. Compose reuses the build cache on later runs.

Stripe uses a real **test-mode** account: put `STRIPE_SECRET_KEY=sk_test_...` (plus `STRIPE_PRICE_ID`, and `STRIPE_WEBHOOK_SECRET` from `stripe listen --print-secret`) in a gitignored `.env` at the repo root, and optionally forward webhooks with `docker compose -f docker-compose.dev.yml --profile stripe up stripe-cli`. Details in the header of `docker-compose.dev.yml`.

## CLI

Install the standalone CLI, then sign in to your cloud organization.

```bash
npm install -g @infrawrench/cli
infrawrench login
infrawrench                # interactive dashboard
infrawrench accounts
infrawrench resources -a prod --json
infrawrench metrics <resource-id> --last 6h
infrawrench costs --group-by provider
```

Read the [CLI guide](./app/packages/website/src/content/docs/features/cli.md). To build from [source](./app/packages/cli), run `pnpm exec turbo run build --filter=@infrawrench/cli`.

## HTTP API and SDKs

The cloud API is described by `app/packages/web/openapi.json`, generated from the Effect HttpApi definitions in `app/packages/api-contract/`. Client SDKs for nine languages — TypeScript, Python, Go, Rust, Ruby, PHP, Java, C#, Swift — are generated from that spec and published on release.

`API_VERSION` in `app/packages/web/src/api/openapi/version.ts` is the single version number for all of it; bump it in the same change as any user-visible API change, then run `pnpm --filter @infrawrench/web generate:openapi`. Nothing publishes until that number changes.

## Documentation

User-facing docs live in `app/packages/website/src/content/docs/` and are published with the website. Architecture, conventions and gotchas for contributors are in [`KNOWLEDGE.md`](./KNOWLEDGE.md); hard rules for code changes are in [`CLAUDE.md`](./CLAUDE.md).

## License

[Business Source License 1.1](./LICENSE).
