# Desktop telemetry receiver

The [Pog handler](src/index.pog) answers `POST /api/hello`. The desktop client sends a random installation token, OS version, architecture, CPU and memory size in bytes. The handler stores one row per token. The first successful call sets `first_use`. Subsequent calls refresh the machine details and `last_use`. The [schema](src/schema.sql) belongs to the telemetry database.

Use Node, Bun and Pog from the repository root.

```sh
pnpm --filter @infrawrench/telemetry test
pnpm --filter @infrawrench/telemetry exec wrangler deploy --dry-run
```

The test command compiles and bundles the Worker before running the request and storage tests. Tests inject a PostgreSQL client and need no credentials. The [release workflow](../../../.infrawrench/ci/telemetry-deploy.yml) tests the same artifact it passes to Wrangler. Production reads its connection string from the `HYPERDRIVE` binding.
