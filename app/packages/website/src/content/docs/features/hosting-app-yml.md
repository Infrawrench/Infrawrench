---
title: Hosting app.yml reference
description: Every key .infrawrench/app.yml takes for Infrawrench Hosting (location, services, scaling, migrations, routes with placement, weights and fallback, and databases), with a complete example.
sidebar_order: 15
---

`.infrawrench/app.yml` describes a [Hosting](./hosting.md) project in its repository: where it lives, its services, its routes and its databases. Everything in it can also be set on the canvas; the file is for teams that want the setup reviewed and versioned with the code.

## Where it is read

- **On every deploy.** The deployed commit's file shapes that release, and only that release. The project's saved settings are not changed, so a preview branch can try a new route table without touching production. A commit without the file deploys the saved settings.
- **By `infrawrench hosting config apply`**, which sends the file to Infrawrench and saves it as the project's settings (services, production's location and routes, and new database nodes). `--dry-run` lists what would change and changes nothing. `infrawrench hosting config export` (or **View app.yml** in a project's menu) writes the saved settings out as a file.

The file is checked whole. A key that isn't listed on this page is a problem, and a file with any problem changes nothing: every problem is listed with where it is (`routes[2].service`, `services.web.scaling.min`). A deploy whose commit has a file with problems stops at its plan, with each problem listed as a refusal.

## A complete example

```yaml
location: london
jurisdiction: UK

services:
  web:
    build: .
    shape: request
    command: npm run build
    start: node server.js
    port: 8080
    healthCheck: /healthz
    scaling:
      policy: fluid
      max: 20
      concurrency: 80
      memory: 1Gi
      cpus: 1
    migrate: npm run db:migrate
    contract: npm run db:contract

  site:
    build: apps/site
    shape: static
    outputDir: dist

  reports:
    build: services/reports
    dockerfile: Dockerfile
    on: aws-prod/lambda

  mailer:
    build: services/mailer
    shape: worker
    scaling: { policy: persistent, min: 1, max: 2 }

  nightly:
    build: services/jobs
    shape: cron
    schedule: "0 3 * * *"
    start: node nightly.js

routes:
  - path: /api/reports/*
    service: reports
    fallback: infrawrench
  - path: /api/live
    service: web
    websockets: true
  - path: /api/*
    methods: [POST, PUT, PATCH, DELETE]
    service: web
  - path: /api/*
    service: web
    weight: 90
  - path: /api/*
    service: web
    on: gcp-prod/cloud-run
    weight: 10
  - path: /*
    host: shop.example.com
    service: site
  - path: /*
    service: web

databases:
  main:
    kind: postgres
    source: provisioned
    env: DATABASE_URL
```

Here `/api/reports/*` runs in a connected AWS account and falls back to Infrawrench for reads, `/api/live` must land somewhere with WebSockets, reads under `/api/*` send a tenth of sessions to Cloud Run, the shop's own domain gets the static site, and everything else goes to `web`.

## Top level

| Key            | Takes                                                          | Default                             |
| -------------- | -------------------------------------------------------------- | ----------------------------------- |
| `location`     | A metro or an area, by id (`london`, `western-europe`) or name | The environment's location          |
| `jurisdiction` | `EU`, `UK`, `CH`, `US`, `CA`, `AU`, `JP`, `SG`, `IN` or `BR`   | None                                |
| `services`     | A mapping of service names to services                         | Required, with at least one service |
| `routes`       | A list of routes                                               | The saved routes                    |
| `databases`    | A mapping of database names to databases                       | None                                |

A location's name is matched without regard to case, accents, spaces or dashes, so `São Paulo`, `sao paulo` and `sao-paulo` are the same. `GB` is read as `UK`. The metros, areas and what a jurisdiction does are on [Locations](./hosting-locations.md). In a deploy, the file's `location` applies to whichever environment is deploying, previews included; without one, each environment keeps its own.

## Services

A service's name is lowercase letters, digits and single dashes, at most 40 characters.

| Key           | Takes                                                                                           | Default                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `build`       | The directory it builds from, relative to the repository's root                                 | `.`                                                                                              |
| `shape`       | `request`, `always-on`, `worker`, `cron` or `static`                                            | `request`                                                                                        |
| `command`     | The build command                                                                               | `npm run build` when `package.json` has a build script                                           |
| `start`       | The command that starts it                                                                      | The image's own                                                                                  |
| `outputDir`   | Where the build writes static files, for static sites                                           | The first of `dist`, `build`, `out`, `public`, `.output/public` and `_site` with an `index.html` |
| `dockerfile`  | A Dockerfile, relative to `build`                                                               | `Dockerfile` when there is one                                                                   |
| `port`        | The port it listens on, 1 to 65535                                                              | `8080`                                                                                           |
| `healthCheck` | A path starting with `/` that answers 2xx or 3xx when the service is ready                      | None                                                                                             |
| `schedule`    | A five-field cron expression in UTC; required for `shape: cron` and refused for any other shape | None                                                                                             |
| `scaling`     | See below                                                                                       | The shape's default                                                                              |
| `on`          | Where it runs (see [`on` and `fallback`](#on-and-fallback))                                     | Infrawrench                                                                                      |
| `location`    | A metro or area for this service alone                                                          | The environment's                                                                                |
| `migrate`     | The expand migration: a command run before the release uploads                                  | None                                                                                             |
| `contract`    | The contract migration: a command held while an older release can still be served               | None                                                                                             |

Paths may not be absolute or contain `..`. On Infrawrench's VMs the app also finds its port in the `PORT` variable, which is why you cannot set `PORT` yourself. A health check gets 60 seconds to answer by default; change that in the service's **Settings**. Without one, a service on Infrawrench's VMs counts as ready as soon as its port accepts a connection, or once it has stayed up for 10 seconds (a background worker never listens).

A cron job's `start` is what each run executes. It runs only in production, only on Infrawrench's VMs, one run at a time and for at most an hour; [Cron jobs](./hosting.md#cron-jobs) has the rest.

`migrate` and `contract` run as CI jobs in the service's build directory, with the service's variables in the environment, so a command reads `$DATABASE_URL` like the app does. They may not contain `${{` or control characters. How they fit around a release is on [Releases and rollback](./hosting-releases.md#schema-migrations).

### Scaling

Scaling applies to services on Infrawrench's VMs. Any key you leave out keeps the shape's default.

| Key           | Takes                                                       |
| ------------- | ----------------------------------------------------------- |
| `policy`      | `fluid` or `persistent`                                     |
| `min`         | 0 to 100 instances. Fluid must be 0; persistent at least 1. |
| `max`         | 0 to 100 instances, not below `min`                         |
| `concurrency` | 1 to 1000 requests an instance takes before another starts  |
| `memory`      | 128 MiB to 32 GiB: `512`, `512Mi`, `512MB`, `1Gi` or `1GB`  |
| `cpus`        | 0.125 to 16 vCPUs                                           |

A plain number is MiB, and `M`/`G` units are read as MiB and GiB. `persistent` needs a paid plan or a verified card. The two policies are described on [Hosting](./hosting.md#where-code-runs).

## Routes

Routes are a list. Each request goes to the most specific route that matches it:

1. A route with a `host` before one without.
2. An exact path before any prefix that also matches (`/api` beats `/api/*` for `/api`), and a longer prefix before a shorter one.
3. A route that names methods before one that doesn't.
4. Then the order in the file.

| Key          | Takes                                                                                                                        | Default            |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `path`       | Required. An exact path (`/health`), a prefix (`/api/*`) or everything (`/*`)                                                |                    |
| `host`       | A hostname, lowercase and in full (`shop.example.com`). It must be one of the environment's domains.                         | Every host         |
| `methods`    | A list (`[GET, POST]`) or a string (`GET, POST`) of `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, in uppercase | Every method       |
| `service`    | Required. A service under `services:` that answers HTTP                                                                      |                    |
| `on`         | Where this route runs the service (see below)                                                                                | The service's `on` |
| `weight`     | 0 to 100, for a weighted split                                                                                               |                    |
| `fallback`   | A placement to retry reads on when the route's own fails                                                                     | None               |
| `websockets` | `true` when the route needs WebSockets wherever it runs                                                                      | `false`            |
| `streaming`  | `true` when the route streams its responses                                                                                  | `false`            |

A `*` may only end a path, after a slash. Paths have no query string, no `//`, and no `.` or `..` segments; anything outside URL-safe characters is percent-encoded. A route can point at a different service than its neighbours, and the same service can run on several placements at once.

**Weighted splits.** Entries with the same `host`, `path` and `methods` are one route with several targets. Every entry of the split needs a `weight`, no two may name the same service on the same placement, and the weights may not all be zero; they are scaled to add up to 100. A browser keeps landing on the same target for the length of its session.

**`websockets` and `streaming`** say what the route needs, and every placement it runs on (its fallback too) is checked against what that placement can do before anything deploys. A route that asks for WebSockets on AWS Lambda is refused in the plan, for example. [Routes and placement](./hosting-routes.md#what-a-route-needs) has each placement's limits.

**`fallback`** is tried once when the route's own placement throws, times out or answers 5xx, and only for `GET`, `HEAD` and `OPTIONS`, since anything else may already have done its work. It runs the same service as the route's heaviest target.

With no `routes:` at all, a deploy uses the saved routes, and a project with none sends `/*` to the first service that answers HTTP.

### `on` and `fallback`

| Value                | Means                                                                                |
| -------------------- | ------------------------------------------------------------------------------------ |
| Left out             | Infrawrench's own compute                                                            |
| `infrawrench`        | Infrawrench's own compute, spelled out (needed for a `fallback`)                     |
| `<account>`          | A connected account, by its name in Infrawrench, on its plugin's first deploy target |
| `<account>/<target>` | A connected account and one of its deploy targets                                    |

Account names are matched without regard to case; two accounts with the same name are refused until one is renamed. The deploy targets are `lambda` (AWS), `cloud-run` (Google Cloud), `machines` (Fly.io), `workers` (Cloudflare) and `deployment` (Kubernetes).

## Databases

| Key      | Takes                                                                                    | Default       |
| -------- | ---------------------------------------------------------------------------------------- | ------------- |
| `kind`   | Required. `postgres`, `mysql`, `redis`, `mongodb`, `sqlite`, `object-storage` or `queue` |               |
| `source` | `provisioned` (by Infrawrench) or `provider` (in your connected account)                 | `provisioned` |
| `env`    | The variable that gets its connection string, such as `DATABASE_URL`                     |               |

A database's name follows the same rules as a project slug. `databases:` is read by `config apply`, which creates each database the file names that the project doesn't have yet, using the first service and account that can hold that kind. A deploy does not create databases. Nothing is removed from a file either: a database the file leaves out is kept, and is removed from the canvas. `attached` is refused here, because attaching means picking an existing database, which the canvas does. See [Variables and databases](./hosting-variables-and-databases.md).

## What `config apply` does with the rest

- Services the file names are created or updated. A saved service the file leaves out is removed, unless a preview environment still routes to it; change that preview's routes first.
- `location` and `jurisdiction` become production's location.
- `routes` become production's routes.
- The whole apply is one change: if any part is refused, nothing is saved.
