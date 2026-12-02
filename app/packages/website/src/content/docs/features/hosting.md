---
title: Hosting
description: Deploy apps from your repositories on git.infrawrench.com, on Infrawrench's compute or in cloud accounts you connected, with a preview environment per branch, releases you can roll back, and one canvas for all of it.
sidebar_order: 15
---

Infrawrench Hosting runs the apps in your [git.infrawrench.com](./git.md) repositories. Push a branch and it builds, plans and deploys; the default branch is production and every other branch gets a preview with its own address. Each service runs on Infrawrench's compute or in a cloud account you connected, and one domain can send some paths to one and some to the other. Whatever runs where, the canvas, the logs, the metrics, the variables and rollback work the same way.

<insert [The Hosting tab on the web app: the projects list with three projects, each showing its repository, production address and production's newest release with its status] here>

The pages under Hosting:

| Page                                                            | What it covers                                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [app.yml reference](./hosting-app-yml.md)                       | Every key `.infrawrench/app.yml` takes, with a complete example                                 |
| [Routes and placement](./hosting-routes.md)                     | Which path goes to which service and where it runs, weights, fallback, route costs and **Move** |
| [Locations](./hosting-locations.md)                             | Metros, areas, jurisdictions, and how one location picks a region for everything                |
| [Releases and rollback](./hosting-releases.md)                  | The deploy steps, plans, rollback, skew protection, canaries and schema migrations              |
| [Variables and databases](./hosting-variables-and-databases.md) | Plain values, write-only secrets, database references, and the three places a database can live |
| [Domains, logs and usage](./hosting-domains-logs-and-usage.md)  | Custom domains, logs, metrics, and what is metered                                              |

## How a project is put together

| Part            | What it is                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Project**     | One app, deployed from one repository. Its slug starts every address it gets.                                                                                          |
| **Environment** | Where a branch runs. The project's production branch (`main` unless you choose another) is **production**; every other branch you push gets a **preview** environment. |
| **Service**     | Something the project runs: a build directory, a shape, a scaling policy and a placement.                                                                              |
| **Route**       | A host and path (and optionally methods) sent to a service on a placement. With no routes, every request goes to the first service that answers HTTP.                  |
| **Release**     | One immutable deploy of an environment: every service's version on every placement, the route table and the variables. Rolling back is switching to an earlier one.    |
| **Location**    | Where an environment lives, entered once. Every placement and database resolves its region from it. See [Locations](./hosting-locations.md).                           |

Production is served at `https://<project>.<hosting domain>` and a preview at `https://<project>--<branch>.<hosting domain>`, with two dashes, so a preview's address can never be another project's. The hosting domain is the one Infrawrench gives apps, shown on each environment. You can add your own domains too ([Domains](./hosting-domains-logs-and-usage.md#custom-domains)).

### Service shapes

| Shape                 | In `app.yml` | What it is                                          | Default scaling              |
| --------------------- | ------------ | --------------------------------------------------- | ---------------------------- |
| **Request-driven**    | `request`    | An HTTP app that runs while requests come in        | Fluid, 0 to 10 instances     |
| **Always on**         | `always-on`  | An HTTP app that keeps running between requests     | Persistent, 1 to 3 instances |
| **Background worker** | `worker`     | A process with no HTTP, such as a queue consumer    | Persistent, 1 instance       |
| **Cron job**          | `cron`       | A command run on a five-field cron schedule         | Fluid, 0 to 1 instance       |
| **Static site**       | `static`     | Files only, served straight from Infrawrench's edge | None                         |

Background workers and cron jobs answer no HTTP, so no route can point at one. Every default starts at 50 concurrent requests per instance, 512 MiB of memory and half a vCPU.

### Cron jobs

A cron job runs its start command on its schedule, each run on a fresh machine booted from the release's image:

- **Schedules are in UTC.** Five fields (minute, hour, day of month, month, day of week) with `*`, lists, ranges, steps and three-letter month and weekday names: `0 3 * * *` is 03:00 UTC every day, `*/15 9-17 * * MON-FRI` every quarter hour in working hours. The service's **Settings** show the next run.
- **Production only.** Runs come from the production environment's live release. A preview builds and deploys a cron job but never runs it.
- **Infrawrench's VMs only.** A cron job placed in a connected account, or one whose build makes a Worker, refuses the plan. Give it a Dockerfile, or build it as a Node or Python app.
- **One run at a time.** When a run is due while the last one is still going, the new one is skipped, not queued.
- **An hour at most.** A run still going after 60 minutes is stopped and marked timed out.
- **A missed minute is skipped**, as cron skips it: a run that could not start within two minutes of its minute (during an outage, say) waits for the next one. After a deploy, the new release never runs a minute the previous one already had.
- **Logs and usage as any instance.** A run's output reaches the logs as **App output**, each run's start and end as **Deploy** lines, and its CPU time and memory are metered and billed like a fluid instance's ([Logs and usage](./hosting-domains-logs-and-usage.md)).

## Where code runs

A service's placement is either **Infrawrench** or one of your connected accounts. You choose one of those; Infrawrench works out the rest from what the build produced:

| The build has                                          | On Infrawrench it runs as                                |
| ------------------------------------------------------ | -------------------------------------------------------- |
| A Wrangler config (`wrangler.toml`, `.json`, `.jsonc`) | A Worker, with its static assets served beside it        |
| Static files and no server (or `shape: static`)        | A static site, served by the router from the asset store |
| A Dockerfile                                           | A VM running the image                                   |
| Neither, for a Node or Python app                      | A VM running an image Infrawrench generates for it       |

A Worker on Infrawrench gets its variables as text and secret bindings, sends its outbound requests to public addresses only, and cannot open TCP sockets of its own, so it reaches a database over HTTP. Its CPU time and subrequests per request are set by your plan.

A VM runs your app on Infrawrench's fleet, on one of two scaling policies:

- **Fluid** starts from zero. On a deploy, Infrawrench boots the app once, waits for its health check to pass and saves the running machine, so every later start is a restore of that machine rather than a fresh boot. It adds instances as concurrent requests grow and stops them when traffic does. You pay for active CPU time and the memory held.
- **Persistent** keeps at least one instance running and is billed on its reserved size. It needs a paid plan or a verified card.

A VM's outbound connections go to public addresses only: never to private or link-local addresses, other machines on the fleet, or outgoing mail.

A placement in a connected account deploys the service with that account's own service: AWS Lambda, Google Cloud Run, Fly Machines, Workers in your Cloudflare account, or a Kubernetes cluster. It runs on that provider's bill. [Routes and placement](./hosting-routes.md) covers what each one does and its limits.

## Create a project

1. Open **Hosting** from the sidebar (under Delivery) on the web app, or on the desktop app in cloud mode.
2. Click **New project**. Give it a **Name**, pick the **Repository** on git.infrawrench.com it deploys from, and its **Production branch**.
3. On the canvas, click **Add a service**. Give it a **Name**, the **Directory** it builds from, its **Shape**, and where it **Runs on**.
4. Click **Deploy**, or push to the production branch.

You can describe the whole project in the repository instead: commit [`.infrawrench/app.yml`](./hosting-app-yml.md) and push. Anything you set on the canvas can be exported with **View app.yml** in the project's menu.

## The canvas

Each project opens in a tab of its own. The bar along the top picks the **Environment** (production, or a preview; **New preview environment...** makes one by hand), switches between **Canvas** and **Routes**, adds a **Service**, **Database**, **Domain** or **Route**, and holds **Deploy**. The arrow beside **Deploy** has **Plan only**, which builds and plans without changing what serves ([Releases](./hosting-releases.md#plan-only-deploys)).

<insert [A hosting project's canvas on the web app: the Internet node on the left, two service nodes (web on Infrawrench, fluid, London; reports on AWS Lambda, eu-west-2) and a Postgres database node on the right, with a dashed route edge to the Lambda service labelled "/api/reports/*" and its latency] here>

The canvas draws the internet, the services and the databases. A service node shows its status, where it runs, its region and its scaling. Route edges are labelled with what they match, their weight and the latency measured on them; an edge that crosses from one placement to another is dashed. Drag nodes to arrange them; the layout is saved for everyone in the project.

Click a node to open its drawer:

- **A service**: **Deployments** (its releases), **Variables**, **Metrics**, **Logs**, and **Settings** (shape, build, port, health check, schedule, scaling, and where it runs).
- **The environment** (the Internet node): **Location**, **Domains**, **Traffic** (canary splits), the skew window, and for a preview, deleting it.
- **A database**: its status, source, region, what previews get, and its connection variables.

<insert [A service's drawer open over the canvas on its Settings tab: Shape "Request-driven", the Build section with Directory and Detected build command, the Scaling section with Fluid selected, Min 0, Max 10, Concurrency 50, Memory 512 and 0.5 vCPUs, and Where it runs with Placement "Infrawrench" and Region "Nearest to the location"] here>

Changes to a service, a route or a variable are saved at once and take effect on the next deploy.

## How a push deploys

Every push to a branch of a repository a project deploys from records a release:

- **The production branch** deploys production.
- **Any other branch** deploys its preview environment, made on the branch's first push at production's location. When your plan's preview environments are all in use, the push deploys nothing until one is freed.
- **Deleting a branch** deletes its preview environment, with its releases and domains. Production keeps serving if its branch is deleted.

The build runs as an [Infrawrench CI](./ci.md) run of the repository, one job per service on a Linux machine, so it is listed on the repository's CI page. It reports nothing on the commit's checks, so a deploy's build never reads as the repository's CI. When several pushes arrive before the first starts deploying, the earlier releases are cancelled and the newest one builds.

The commit's `.infrawrench/app.yml`, when it has one, shapes that release only. It never changes the project's saved settings, so a commit on a preview branch cannot reconfigure production. To change the saved settings from the file, run `infrawrench hosting config apply`.

**Merging** a branch is a push to the production branch, so production deploys the merged commit, and deleting the merged branch removes its preview. To put a preview's exact build in production instead, **Promote** one of its releases: production deploys the same commit and reuses the preview's build rather than building again.

## Permissions

| Permission       | What it allows                                                                                                                                       | Who holds it      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `hosting:read`   | See projects, environments, releases, plans, logs, metrics and the location preview                                                                  | Members and above |
| `hosting:write`  | Create projects; edit services, routes, variables, `app.yml` settings and database settings; add domains and preview environments                    | Members and above |
| `hosting:deploy` | Change what serves: deploy, apply a plan, roll back, promote, canary splits, ending the skew window, and deleting a project, environment or database | Admins and owners |

The split lets everyone shape a project while you choose who may change what production serves. A [custom role](../team-and-billing/roles-and-permissions.md#custom-roles) can grant `hosting:deploy` to anyone, and [API keys](../team-and-billing/api-keys.md) take the same three as scopes.

## Hosting everywhere else

- **CLI**: `infrawrench deploy`, `infrawrench up`, releases, rollback, routes, logs, variables and usage. See [Deploy with Infrawrench Hosting](./cli.md#deploy-with-infrawrench-hosting).
- **Mobile**: the [mobile app](./mobile-app.md) lists projects under **Resources > Hosting**: each environment's services, databases and releases, a release's steps and plan, and the logs. You can **Roll back** to a retained release or **Promote** a preview's release from there, after a confirmation, with `hosting:deploy`.
- **git.infrawrench.com**: a branch's page shows a **Deployment** card with its preview's address, newest release and plan. See [Issues and branches](./git-branches.md#deployments).
- **Terraform**: projects, services, preview environments, routes, variables and domains are resources of the [Infrawrench Terraform provider](./terraform-provider.md#hosting). Deploys are not; pushes and the CLI make those.

## Good to know

- Projects, services per project, preview environments, custom domains, retained releases, the longest skew window and databases Infrawrench provisions are all limited by your plan. A change that would pass a limit is refused with the limit in the message.
- On the desktop app, Hosting is available in cloud mode.
- Builds count as CI runs of the repository.
