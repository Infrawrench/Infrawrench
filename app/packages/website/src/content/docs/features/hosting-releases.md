---
title: Hosting releases and rollback
description: How an Infrawrench Hosting deploy builds, plans and switches every service at once, how to roll back without a rebuild, and how skew protection keeps each browser on the release it loaded.
sidebar_order: 15
---

A [Hosting](./hosting.md) release is one immutable deploy of an environment: the version of every service on every placement, the route table and the variables. A deploy puts all of it beside what is serving, checks it, and switches at once. Rolling back switches back at once, routes and variables included.

## The steps

| Step                            | What happens                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Build**                       | Every service is built once, in one [CI](./ci.md) run of the repository with a job per service.                                            |
| **Plan**                        | The whole change is worked out and checked: services, routes, variables, domains, resources, migrations and where each placement resolves. |
| **Provision infrastructure**    | Databases the release uses are waited for, and new custom domains are set up.                                                              |
| **Expand migrations**           | Each service's `migrate:` command runs.                                                                                                    |
| **Upload new versions**         | Every placement gets the new version beside the old one, and each must pass its health check. Nothing serves it yet.                       |
| **Switch traffic**              | One write to the route table, published to the router. From here the release is live.                                                      |
| **Retain the previous release** | The release that was live is kept addressable for the skew window, then pruned.                                                            |

A release reads **Building** through the plan, **Deploying** from provisioning on, and **Live** once traffic switches. The one before it becomes **Retained**, and **Pruned** when its window ends. A release can also be **Planned** (stopped at its plan), **Failed** or **Cancelled**.

If a step fails before traffic switches, the release fails and the environment keeps serving what it served; nothing half-deployed is ever live. A provider that answers with a temporary error is retried with a growing delay before the step gives up. If something fails after the switch, the release stays live.

When you push again before a release starts deploying, the older release is cancelled and the newest one builds. **Cancel** on a release in progress stops it, along with its build and migration runs.

<insert [The Deployments tab of a service's drawer: a live release 15 with its seven-step strip all done, a retained release 14 with a Roll back button and "retained until" time, a failed release 13 whose Upload step is red with its message, and a Plan button on each] here>

## The plan

Every release has a plan, shown on the release (**Plan** in the Deployments tab), in the CLI (`infrawrench hosting release 14`), on the branch's page on git.infrawrench.com, and on the mobile app. It lists:

- **Location**: the city everything resolved from and the region each placement landed in.
- **Services**: added, changed or the same, with their runtime and placements. A service whose build is identical to the last release's reads as the same.
- **Resources**: what the release creates or changes in your accounts.
- **Migrations**: the expand and contract commands, with any contract step being held.
- **Routes**, **Variables** and **Domains**: what was added, changed or removed.
- **Issues**: notes, warnings, and refusals.

A refusal stops the deploy at the plan: a route that needs something its placement lacks, a placement outside the [jurisdiction](./hosting-locations.md#jurisdictions), an account missing a permission, a problem in the commit's `app.yml`. Warnings are shown and let it go ahead.

<insert [The Deploy plan dialog for a release: the Location section reading "Resolves from London", Services with web changed and reports the same, a Migrations section with one Expand command and one Contract command marked Held, a refusal saying "Placement account:aws-prod:lambda does not support WebSockets", and the Cancel release and Apply buttons at the bottom] here>

### Plan-only deploys

The arrow beside **Deploy** has **Plan only** (`infrawrench hosting deploy --plan` in the CLI). The release builds and plans, then stops as **Planned** without changing anything. Read the plan, then **Apply** to carry on from there, or **Cancel release** to drop it. A planned release with refusals can't be applied; fix them and deploy again.

## Roll back

A retained release can be made live again while its window is open: **Roll back** on it in the Deployments tab, the mobile app, or `infrawrench hosting rollback` (the newest retained release, unless you give a number). Nothing is rebuilt. The router switches to that release's route table, which points at its own versions, still deployed on every placement, with the variables it had. It takes as long as one write.

Once a release's window ends and it is pruned, rolling back to it means deploying its commit again.

## Promote

**Promote** on a preview's live or retained release deploys production from it: the same commit, reusing the preview's build when it is of that commit, so production runs exactly what the preview ran. It goes through the plan and every step like any deploy.

## Retention

After a deploy, the release that was live is retained for the environment's **skew window**: 24 hours unless you change it in the environment's drawer, up to the longest your plan allows. Your plan also caps how many retained releases an environment keeps; past that, the oldest are pruned early. The live release is never pruned.

Pruning removes a release's versions from every placement: the Lambda version and its image, the Cloud Run revision, the Fly app, the Kubernetes objects, the snapshot on Infrawrench. Cloudflare can't delete a Worker version, so on a Workers placement in your account it keeps the newest 100 itself. Retained releases are metered while they are kept ([usage](./hosting-domains-logs-and-usage.md#usage-and-billing)).

## Skew protection

During a deploy, a browser can have a page from the old release open while the new one starts answering. Its next request might ask the new release for an asset that only the old one had, or post a form the new code doesn't expect. Hosting keeps each browser on the release it loaded, for as long as the skew window lasts:

- **Every retained release stays addressable.** Its versions stay deployed on every placement until it is pruned.
- **A cookie pins the browser.** The router sets `__iw_release` on every page (document) response: `<release id>.<session>`, `Secure; SameSite=Lax; Path=/`, for the skew window. Requests that carry it go to that release while it is retained. The session part keeps a browser on the same target of a [weighted split](./hosting-routes.md#weighted-splits).
- **A header does the same for other clients.** An API client, or a page on another subdomain (the cookie is host-only), can send the same value as `x-iw-release`. The header wins over the cookie.
- **Every response says which release served it**, in `x-iw-release`.
- **Assets outlive their release.** Files whose names carry a content hash (`assets/index-3f9a2c1b.js`) are kept for the life of the project, so an old page's assets always load.
- **A pin to a release that is gone** falls through to the live release, and the response carries `x-iw-release-missing` with the release it asked for. A framework can use that to reload the page.
- **WebSockets** on Infrawrench's VMs stay on the old release's machine until they close or its drain time runs out.

The cookie is deliberately readable by your page's scripts, so your client code can see which release served it.

Skew protection covers requests from browsers and API clients. It doesn't cover queues and background jobs: a message written by one release may be read by the next, so keep their formats compatible across a deploy.

### End the skew window

For a security fix, you may want every browser on the new code at once. In the environment's drawer, **End skew window now** moves every browser pinned to an older release onto the live one. `infrawrench hosting revoke-pins` does the same, and `infrawrench hosting deploy --revoke-pins` ends every pin the moment that deploy goes live.

## Canaries

A canary split sends a share of new sessions to a retained release, and the live release takes the rest. Open the environment's drawer, go to **Traffic**, pick the release, set its share and click **Apply split** (or `infrawrench hosting canary <release> <percent>`). Setting the share to 0 ends the split.

Only a release that is retained and inside its window can take a share, so a canary works like this: deploy the new release, then give the release before it most of the traffic (say 90%), and lower that share as the new one proves itself. Each browser stays on the release it was given, because the split is sticky by the release cookie.

<insert [The environment drawer's Traffic section: the Canary release picker set to release 14, Share of traffic 90%, the Apply split button, and below it the Skew window section with the End skew window now button] here>

## Schema migrations

Old and new code serve side by side during the skew window, so a database schema has to work for both. Migrations are split in two, and each service names its own commands in [app.yml](./hosting-app-yml.md#services):

- **`migrate:`** is the **expand** half: additions only (new tables, new nullable columns). It runs before the new release uploads, so the old release keeps working on the new schema.
- **`contract:`** is the **contract** half: removing what the old code still reads. It is held while any older release is retained, and runs once none is. The plan marks it **Held** until then.

Each runs as a CI job in the service's build directory, with the service's variables (masked in its log), after installing the directory's dependencies when it has a lockfile. A migration that fails fails the release before anything uploads. A contract step that is still held is listed again in the next release's plan, until it has run.
