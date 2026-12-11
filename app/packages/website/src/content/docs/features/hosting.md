---
title: One-click hosting & branch previews
description: Deploy Ombud repositories to Cloudflare Workers, Neon Postgres with Hyperdrive, and AWS Lambda SnapStart with branch previews, skew protection, SQL console, and account ejection.
sidebar_order: 7
---

Ombud Hosting turns any repository on [ombud.io](https://ombud.io) into a live deployment with automatic branch previews on `*.ombudpreviews.com`, database branching, skew protection, and one-click ejection to your own Infrawrench cloud accounts.

## One-click deploy and `.infrawrench/deploy.yml`

Open the **Hosting** tab on any repository (or tick **Host on Ombud** when creating a new repository) and click **Analyze with AI** or **One-click enable & deploy**.

Ombud inspects your repository and maps it into `.infrawrench/deploy.yml`:

- **Cloudflare Workers** handles static assets, SSR, API routes, and **Durable Objects** (including WebSockets and SQLite- or KV-backed state) by default.
- **AWS Lambda SnapStart** container fallback is enabled automatically when native Node modules (`sharp`, `better-sqlite3`, `bcrypt`, `canvas`, etc.) or custom Dockerfiles are detected.
- **Neon Postgres + Cloudflare Hyperdrive** provisions a managed Postgres database with edge connection pooling and copy-on-write preview branches.
- **Database migrations** (Drizzle, Prisma, Knex, Alembic, or SQL scripts) run with an advisory lock before traffic shifts to a new deployment.

<insert screenshot of the repository Hosting tab showing the AI analyzer, .infrawrench/deploy.yml editor, and One-click enable & deploy button here>

## Automated deployment and branch previews

Every push to your default branch builds, migrates, and deploys an immutable production version. Feature branches automatically deploy to `<branch>--<project>.ombudpreviews.com` with their own Neon database branch and tear down when the branch is deleted.

### Preview access protection

Configure preview access under **Repository Settings > Hosting**:

- **Auto** (default): public for public repositories, restricted to repository members for private repositories.
- **Public**: anyone with the `*.ombudpreviews.com` URL can view the preview.
- **Repository members**: visitors sign in with Ombud and must have read access to the repository.
- **Password protected**: visitors enter a PBKDF2-verified password set by a repository administrator.

### External contributor opt-in

For repositories in an organization, branch previews pushed by contributors outside the organization wait in `awaiting_approval` until a maintainer clicks **Approve preview** for that exact commit SHA on the branch page or Hosting tab.

## Cloudflare Durable Objects

Workers deployed through Ombud Hosting support Cloudflare Durable Objects out of the box:

- **Automatic discovery**: declare `durable_objects.bindings` and `migrations` in `wrangler.jsonc`, `wrangler.json`, or `wrangler.toml` (including redirected `dist/server/wrangler.json` emitted by `@cloudflare/vite-plugin`), or configure `edge.durableObjects` and `edge.migrations` directly in `.infrawrench/deploy.yml`.
- **State preservation & incremental migrations**: Workers that define local Durable Objects deploy to a stable script per environment (`<project>` for production, `<project>--b-<branch>` for preview branches) so SQLite and KV Durable Object storage persists across deploys while each preview branch gets isolated state that tears down when the branch is deleted. Ombud reads the live script's `migration_tag` before uploading and sends only unapplied migrations (or synthesizes SQLite migrations automatically when `edge.durableObjects` is used without an explicit `migrations` list).
- **WebSockets & hybrid apps**: `*.ombudpreviews.com` and custom domains pass WebSocket `101` upgrades through to Durable Objects directly, and hybrid Workers re-export named Durable Object classes alongside `nativeRoutes` Lambda fallback.
- **Ejection**: ejecting Cloudflare emits the `durable_object_namespace` bindings and `migrations` in the generated Terraform HCL. Durable Object storage does not transfer between Cloudflare accounts automatically and starts fresh in your connected account after cutover.

## Skew protection across Workers and Lambda

Every stateless deployment publishes an immutable Cloudflare Worker script (`<slug>--d-<shortId>`) and, for hybrid apps, an immutable AWS Lambda SnapStart version and alias (`d-<shortId>`). Workers that define local Durable Objects instead update a stable per-environment script in place so Durable Object state survives every rollout.

- Top-level HTML navigations advance to the latest active deployment and set the `__ombud_dpl` cookie.
- Follow-up API, server-action, and asset requests stay pinned to the version that served the page for the configured skew window (24 hours and 10 retained versions by default), preventing mismatched client/server bundles during rollouts.

## Databases, Cloudflare Hyperdrive, and SQL console

- **Managed Neon Postgres** automatically binds a Cloudflare Hyperdrive pool to your Worker.
- **Connect external databases**: in **Repository Settings > Hosting**, attach any external Postgres or MySQL connection string via Cloudflare Hyperdrive edge pooling and optional query caching.
- **Built-in SQL console**: when your database is managed (not ejected), administrators can inspect schemas and run read-only or write SQL queries across production and preview branches directly inside **Repository Settings > Hosting**. Once a Neon database is ejected to your own account, the built-in SQL console is disabled.

<insert screenshot of Repository Settings > Hosting showing Custom Domains, Hyperdrive databases, and the built-in SQL console here>

## Custom domains (Cloudflare for SaaS)

Attach custom domains (such as `app.example.com`) under **Repository Settings > Hosting > Custom domains**. Ombud creates a Cloudflare for SaaS custom hostname, displays the required CNAME and TXT records, and automatically provisions TLS once DNS verifies.

## Managed OCI container registry

Hybrid and Lambda SnapStart deployments push container images to `registry.ombud.io/<owner>/<repo>/<image>`, backed by Cloudflare Workers and R2 with **$0 egress**. You can also push custom images with `docker push`.

## Eject to your Infrawrench accounts

At any time, open **Repository Settings > Hosting > Eject to your Infrawrench accounts** to move Cloudflare Workers, Neon Postgres, and/or AWS Lambda SnapStart directly into cloud accounts connected to your Infrawrench organization.

- Preview the exact migration steps and generated Terraform HCL before confirming.
- Ejected providers carry **$0 Infrawrench hosting markup** and are billed directly by your own cloud accounts.
- **The container registry is never ejected**: images remain hosted on Ombud's managed R2 registry so you never have to run or pay egress on a separate registry.

## Organization Neon and AWS limits

Organization administrators with `git:admin` can configure compute, storage, concurrency, region, skew protection, and monthly budget ceilings in **Settings > Hosting** (available in both the Infrawrench web and desktop apps). Per-repository overrides in Ombud are clamped to the organization ceiling.

<insert screenshot of Infrawrench Settings > Hosting showing Neon Postgres limits, AWS Lambda SnapStart limits, monthly usage breakdown, and hosted repositories here>

For component rates and included monthly allowances, see [Billing and plans](../team-and-billing/billing-and-plans.md#hosting).
