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

## Core

Core is written in [Pog](./pog/README.md). The browser, edge Worker and session API use the JavaScript runtime. The desktop app, Lambda and background scheduler compile to Rust. The [scheduler](pog/packages/api/src/poller.pog) owns the GitHub App watcher, including branch, pull request, deployment and repository checks.

Each [provider](pog/packages/providers/src/plugins) defines its calls, credentials and resource types. Pog compiles the providers into the application. Run `node pog/scripts/generate-plugins.mjs --check` to verify the provider catalog and permission checklists. Existing account IDs, plugin IDs and resource type IDs remain valid.

## Repo layout

```
infrawrench/
├── pog/                    # Core, desktop, web, API, providers and scheduler
├── app/packages/
│   ├── cli/                # Pog CLI, terminal dashboard and packaging
│   ├── web/                # Web tasks, PostgreSQL migrations, OpenAPI and SDK generators
│   ├── egress-proxy/       # Pog Worker for workflow fetches and probes
│   ├── mobile/             # Expo iOS and Android companion
│   ├── ui/                 # Shared CSS theme for Ombud and Wakebox
│   ├── client-core/        # Shared TypeScript helpers for mobile and other clients
│   ├── server-core/        # Shared ORM schema and Worker services for Ombud and Wakebox
│   ├── instances-sync/     # Pricing data jobs
│   ├── bastion-agent/      # Self-hosted Pog agent for outbound connections
│   ├── telemetry/          # Pog Worker for desktop usage pings
│   └── website/            # Astro landing site and docs
├── git/                    # Ombud
├── wakebox/                # Wakebox
├── infra/                  # Deployment, Terraform and development images
└── patches/                # pnpm patchedDependencies
```

Pog packages share the root `pog.toml`. The JavaScript toolchain uses pnpm workspaces and Turborepo.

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
pog rizz --write path/to/file.pog
```

To run a single app:

```bash
pog workspace run @infrawrench/pog-desktop . --force
pnpm --filter @infrawrench/web dev
pnpm --filter @infrawrench/mobile dev      # Expo; add ios / android to build natively
pnpm --filter @infrawrench/website dev
```

### Cloud stack in Docker Compose

Compose starts the web app, scheduler, Postgres and [WorkOS emulator](https://github.com/workos/emulate) with local credentials.

```bash
docker compose -f docker-compose.dev.yml watch
```

Then open http://localhost:3000 and log in as `dev@infrawrench.local` / `devpassword1!` (seeded in `infra/docker/workos-emulate/seed.yaml`). Migrations run automatically on `up`. The web app reloads on source edits. Changes to the [scheduler](pog/README.md#production-scheduler) rebuild its Rust binary. The first build downloads the Pog compiler and compiles the locked Cargo dependencies. Compose reuses the build cache on later runs.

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

## Database

The [Pog migration runner](app/packages/web/scripts/migrate.pog) uses `DATABASE_URL`, the existing SQL journal and the deployed Drizzle history table. Status runs in a read-only transaction. Upgrades verify every applied checksum and take a PostgreSQL transaction lock. Keep applied migrations immutable.

```sh
pnpm --filter @infrawrench/web db:check
pnpm --filter @infrawrench/web db:status
pnpm --filter @infrawrench/web db:migrate
```

For schema changes, edit the [shared ORM definitions](app/packages/server-core/src/db) and use `pnpm --filter @infrawrench/web db:generate`. Use `db:new "backfill name"` for a SQL-only migration. Review the SQL and commit the migration and journal together.

## HTTP API and SDKs

[openapi.json](app/packages/web/openapi.json) defines the HTTP contract and its `info.version` sets the version of all nine client SDKs. Change the document and the [Pog handlers](pog/packages/api/src/domains) together. Bump the version for a user-visible API change, then run `pnpm --filter @infrawrench/web generate:openapi`. This refreshes provider enums, the compressed public document, examples and SDKs. The release workflow publishes each new version once.

Use `pnpm --filter @infrawrench/web test:sdk` to check the documents and language generators without writing client packages. List the targets with `pnpm --filter @infrawrench/web generate:sdk -- --list` or run `pog run scripts/generate-sdk.pog -- --list` from `app/packages/web` with the current compiler.

## Documentation

User-facing docs live in `app/packages/website/src/content/docs/` and are published with the website. Architecture, conventions and gotchas for contributors are in [`KNOWLEDGE.md`](./KNOWLEDGE.md); hard rules for code changes are in [`CLAUDE.md`](./CLAUDE.md).

## License

[Business Source License 1.1](./LICENSE).
