---
title: Hosting variables and databases
description: Give Infrawrench Hosting services plain variables, write-only secrets and references to a database's connection, and add databases provisioned by Infrawrench, created in your own account, or attached from what you already have.
sidebar_order: 15
---

## Variables

A [Hosting](./hosting.md) service reads its configuration from environment variables. Set them on a service's **Variables** tab, or with `infrawrench hosting env set`.

| Kind                     | What it holds                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Plain**                | A value anyone with `hosting:read` can see.                                                                                         |
| **Secret**               | A value that can be written and never read back. The app, the API, the CLI and the release records all show only whether it is set. |
| **Reference > Database** | One output of a database node (its connection string, host, password and so on), filled in when a release deploys.                  |

<insert [A service's Variables tab: LOG_LEVEL as a plain value for All environments, STRIPE_KEY shown as a secret with "Set" and a New secret value field, and DATABASE_URL as a reference to the main database's connection output, with the Add variable form open below] here>

Each variable has a scope: **All services** or **This service**, and **All environments** or **This environment**. When the same name is set more than once, the narrowest wins: one service in one environment, then one service, then one environment, then the whole project. So a preview can override `LOG_LEVEL` without touching production.

- Names are uppercase letters, digits and underscores, starting with a letter or underscore. `PORT` and names starting with `IW_` or `INFRAWRENCH_` are kept for the platform.
- A value is at most 32 KiB.
- A change takes effect on the next deploy. A release keeps the variables it was deployed with, so a [rollback](./hosting-releases.md#roll-back) brings back the old values too.
- Releases record variable names and references only. A secret's value is never in a release, a plan or a log.

On Fly Machines and Cloudflare Workers in your account, every variable is stored as one of that provider's secrets. On AWS Lambda all of a service's variables together are at most 4 KB.

`infrawrench hosting env set NAME --secret` reads the value from standard input, never the command line. `infrawrench hosting run -- <command>` runs a command on your machine with an environment's plain variables; secrets and database references are left out and named.

## Databases

Click **Database** in a project's top bar to add one. **Where it lives** has three choices, and all three give the same node on the canvas: the same connection variable, location, previews and place in a release.

| Where it lives                | Whose account                  | Who pays                           | What happens                                                                |
| ----------------------------- | ------------------------------ | ---------------------------------- | --------------------------------------------------------------------------- |
| **Infrawrench** (provisioned) | Infrawrench's                  | You, through your Infrawrench bill | Infrawrench creates it with the provider's plugin under its own credentials |
| **In my account**             | One of your connected accounts | You, on the provider's bill        | The plugin's own create form opens, with the region filled in               |
| **Attach existing**           | One of your connected accounts | Unchanged                          | Pick a database the account already has; nothing is created or changed      |

<insert [The Add a database dialog: Where it lives set to In my account, Kind Postgres, Service Neon, Account "acme-neon", Connection variable DATABASE_URL, Each preview environment gets "Shared with production", and the Continue button] here>

**Kind** is Postgres, MySQL, Redis, MongoDB, SQLite, Object storage or Queue. Which services and accounts are offered for each comes from the plugins' own resource types: any plugin with a managed database of that kind takes part, such as Neon, PlanetScale, Supabase, Upstash, RDS or Cloud SQL. A kind no connected account can hold says so; connect one first.

### Provisioned by Infrawrench

For a team that just wants a database, with nothing to connect first. Infrawrench creates it through the provider's plugin in its own account, at the smallest size, with a generated name, placed at the environment's [location](./hosting-locations.md). Its storage is metered on your Infrawrench bill ([usage](./hosting-domains-logs-and-usage.md#usage-and-billing)), and your plan caps how many you can have. When the server has no provider set up for a kind, that kind can't be provisioned and the dialog says so.

Deleting a provisioned database detaches it from the project at once and keeps the database itself for 7 days before it is deleted for good.

**Move to my account** in the database's drawer is where moving it into one of your connected accounts will go. It isn't automated yet: the move is refused with the steps to do it by hand, which are to add a new node in your account, copy the data with the engine's own dump and restore, point the variable at the new node, and remove the old one.

### In your account, or attached

**In my account** opens the plugin's own create form, the one the plugin uses everywhere else in Infrawrench, with the region filled in from the location and the sizes it offers. **Attach existing** lists the databases the chosen account already has and records the one you pick.

Removing either kind of node only detaches it: the database stays in your account, untouched.

### What every database node gets

- **A connection variable.** Name it when you add the node (`DATABASE_URL` is usual). Services get it as a reference to the node, never a copied string, so it follows the node. You can add more references to its other outputs on the Variables tab.
- **A drawer** with its status, source, region, what previews get, the resource it is, and **Open in resource view**, which opens the database in Infrawrench's own resource view, with the SQL editor or KV console, metrics, backups and cost where its plugin offers them.
- **A place in each release.** A release that uses a database waits for it to be ready, and fails with its message if it failed.
- **Migrations** from the release's [expand and contract](./hosting-releases.md#schema-migrations) steps run against it.

### Preview environments

Each node says what a preview environment gets, under **Each preview environment gets**:

| Choice                            | Means                                                   |
| --------------------------------- | ------------------------------------------------------- |
| **Shared with production**        | Previews read and write the same database. The default. |
| **A branch per preview**          | A branch of the database for each preview.              |
| **An empty database per preview** | A new, empty database for each preview.                 |

No provider plugin offers database branching to Hosting yet, so **A branch per preview** isn't offered, and a preview of a node set to **An empty database per preview** gets no connection variable at all, with a message on its release, rather than production's data. Until that changes, give previews **Shared with production**, or attach a separate database for them.

## Good to know

- The database's region follows the environment's location when it is created. Changing the location later never moves a database.
