# Infrawrench in Ship

`packages` holds the server (`api`), the screens (`ui`, `ui-core`) and the provider plugins (`providers`, `plugin-base`); `apps` holds the programs built from them: `api`, `web` and `desktop`.

```sh
shipc build .                     # from the repository root
shipc test .
cd ship && node scripts/package-server.mjs
docker build --platform linux/arm64 -f server.Dockerfile dist/server
```

## Running it in place of the current servers

The server uses the current app's tables, encryption key and environment (`app_env`), and doesn't run migrations: keep using `pnpm --filter @infrawrench/web db:migrate`. One image does the work of the web gateway, the API, the poller and `github-watcher`, so it fits the session gateway's slot: port 3000, `/healthz`, a read-only disk with a writable `/tmp`, and a clean stop on SIGTERM. The two instances reach each other through `POD_IP` and `INTERNAL_RELAY_SECRET`, as now, and use the same lease table to agree on which of them does the background work. Without both settings, every instance does it.

1. Try it against a Neon branch of production first, with `INFRAWRENCH_POLLER=off` so that nothing is polled, sent or billed twice.
2. Push the image to the session gateway's repository as `session-arm64`, still with `INFRAWRENCH_POLLER=off`. The front Worker answers most API requests itself, so only sessions reach the new server.
3. Stop the Lambda poller, the poller Worker and `github-watcher`, then unset `INFRAWRENCH_POLLER`. Don't run old and new together: account syncs are claimed in the database, but other background work, such as messages and billing, could happen twice.
4. Remove the web Worker's route. Every request then goes to these servers. This is the rollback in `infra/README.md`, used on purpose.

To go back, set `INFRAWRENCH_POLLER=off`, restore the route, push the previous image and start the old pollers. The tables stay readable to both.

| Variable                                                                              | Meaning                                                                                |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `INFRAWRENCH_POLLER`                                                                  | unset does everything, `off` only serves requests, `only` only works in the background |
| `INFRAWRENCH_WEB_ROOT`, `INFRAWRENCH_WORKFLOW_RUNNER`, `INFRAWRENCH_WORKFLOW_RUNTIME` | set by `server.Dockerfile`                                                             |

`POLLER_SCOPE` isn't read: this server polls every account. `POLLER_TICK_MS`, `POLLER_CONCURRENCY` and the Lambda settings don't apply.
