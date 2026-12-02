---
title: Hosting routes and placement
description: Send each path of an Infrawrench Hosting app to a service on Infrawrench or in one of your cloud accounts, behind one domain, with weighted splits, fallback, per-route costs and a Move button.
sidebar_order: 15
---

A [Hosting](./hosting.md) environment's routes decide which service answers which request, and where that service runs. One domain can send `/api/reports/*` to AWS Lambda in your account and everything else to Infrawrench, so cookies, sessions and CORS behave as one app, and a deploy changes all of it at once.

## The Routes view

Open a project and click **Routes** in the top bar. Each row is a route: its **Host** (or **Any host**), its **Path**, its **Methods** (or **Any method**), and one or more targets, each a **Service** on a **Placement** with a **Weight**. **Add route** adds one, **Add target** splits a route across services or placements, **Fallback** picks where reads are retried, and the arrows reorder routes. **Save routes** saves the table; it takes effect on the next deploy.

<insert [The Routes view of a hosting project: four routes, one of them split 90/10 between web on Infrawrench and web on Google Cloud Run, a route to AWS Lambda with Fallback set to Infrawrench, each target showing its monthly cost and p95 latency, and a "Move to Infrawrench" link beside the Lambda target] here>

The table is saved whole and checked whole: every problem in it is listed at once, and nothing is saved until all are fixed. An environment has at most 200 routes and a route at most 10 targets. A route with a host only matches that host, and the host must be one of the environment's [domains](./hosting-domains-logs-and-usage.md#custom-domains).

With no routes at all, every request goes to the first service that answers HTTP. Which route wins when several match, and every rule for paths and methods, is in the [app.yml reference](./hosting-app-yml.md#routes).

## Placements

A placement is **Infrawrench** or one of your connected accounts with a deploy target. A service has a placement of its own, and a route can run that service somewhere else: the same build is deployed to every placement a release's routes use, and a route can point at a different service than its neighbours.

The accounts you can pick are the ones whose plugin can host services:

| Placement              | Runs a service as                                                         | Takes                       | WebSockets | Streaming | Request body | Request time |
| ---------------------- | ------------------------------------------------------------------------- | --------------------------- | ---------- | --------- | ------------ | ------------ |
| **Infrawrench**        | A Worker, a static site or a VM, from what the build produced             | Anything the build produces | Yes        | Yes       | No set limit | No set limit |
| **AWS Lambda**         | One function per service, one published version per release               | A zip or a container image  | No         | No        | 4 MiB        | 30 minutes   |
| **Google Cloud Run**   | One service, one revision per release                                     | A container image           | Yes        | Yes       | 32 MiB       | 60 minutes   |
| **Fly Machines**       | One Fly app with one Machine per release                                  | A container image           | Yes        | Yes       | No set limit | No set limit |
| **Cloudflare Workers** | One Worker script, one version per release                                | A Wrangler build            | Yes        | Yes       | 100 MB       | No set limit |
| **Kubernetes**         | A Deployment, Service and Ingress per release, in a namespace per project | A container image           | Yes        | Yes       | 100 MB       | 60 minutes   |

Everything a deploy target creates in your account is tagged as Infrawrench Hosting's, and Infrawrench only deletes what it can show it made: something it keeps a record of, or something whose tags name one of your releases. Each target runs on that provider's bill.

Every plan checks each account a release uses: the permissions its target needs, which of its regions are enabled, and anything else missing. A placement whose account fails the check is refused in the plan, naming what it lacks.

### AWS Lambda

The router calls the function with Lambda's Invoke API, signed with credentials for a role that may only invoke that function, refreshed every hour. Zip builds are at most 50 MB and run on x86_64; images run on their own architecture. The connection must be an IAM user rather than the root user. Permissions and details: [AWS](../plugins/aws.md#hosting).

### Google Cloud Run

Revisions keep Cloud Run's invoker check on; the router reaches each one at its own tagged address with an ID token that lasts an hour. Images must be `linux/amd64`. Permissions and details: [Google Cloud](../plugins/gcp.md#hosting).

### Fly Machines

Each release is its own Fly app at `<app>.fly.dev`, whose Machine starts on a request and stops when idle. The connection needs an organization token. Details: [Fly.io](../plugins/fly.md#hosting).

### Cloudflare Workers

The build must have a Wrangler config. Each release is a Worker version uploaded without deploying, reached by the router at its preview address on your account's `workers.dev` subdomain, so the account needs one. Those preview addresses are public: someone who learns one can reach that version without going through the router. Workers that declare Durable Objects are refused, because they get no preview address. Variables become secrets (at most 128, 5 KB each); static assets are at most 25 MiB per file and 100,000 files. Cloudflare keeps a script's newest 100 versions and has no way to delete one, so old releases are not pruned from the account. The connection's token needs Account Settings: Read and Workers Scripts: Edit.

### Kubernetes

Set two things on the cluster's connection first. **Hosting registry** is one of the registries the cluster already has a pull secret for, and that secret's credentials must be allowed to push. **Hosting domain** is a domain your ingress controller serves with a wildcard DNS record and a default certificate covering it; each release answers at `<release>.<domain>`. The connection needs, cluster-wide: namespaces, Deployments, Services, Ingresses and Secrets. Each project gets a namespace, `iw-<project>`, and each release a Deployment of one replica. Promoting a release points a stable Service named after the service at it, for clients inside the cluster. A Kubernetes placement has no region: it runs wherever the cluster is.

## What a route needs

A route can say it needs **WebSockets** or **streaming responses** (`websockets: true` and `streaming: true` in [app.yml](./hosting-app-yml.md#routes)). Before anything deploys, each placement the route runs on, its fallback included, is checked against the limits in the table above. A route that needs WebSockets on AWS Lambda is refused in the plan, naming what Lambda doesn't support; nothing deploys until it is moved or its needs change. On the canvas, such a route shows **Needs WebSockets** or **Streams responses**.

The router holds every route to its placement's limits as well: a WebSocket upgrade on a route whose placement has none answers 426, and a body over the limit answers 413, before the request reaches your app.

## Weighted splits

A route with several targets splits its traffic between them by weight. Weights are whole numbers from 0 to 100 and are scaled to add up to 100. A browser stays on the target it first landed on for its session, so a user doesn't flip between versions mid-visit.

Use a split to move a route from one placement to another a step at a time, in either direction (10% on Cloud Run, then 50%, then all of it), or to run one service beside another. A split between two **releases** rather than two placements is a canary; see [Releases and rollback](./hosting-releases.md#canaries).

## Fallback

A route's **Fallback** is a second placement for the same service. When the route's own placement throws, takes longer than 30 seconds or answers 5xx, the router retries the request once on the fallback. It only does that for `GET`, `HEAD` and `OPTIONS`: a `POST` may already have done its work. A fallback on a route that takes none of those methods, or one that is already among the route's own placements, is shown as a warning in the plan.

## What a route costs, and Move

Beside each target, the Routes view shows what the route costs per month where it runs, and its p95 latency. The cost comes from the router's request counts and durations, plus the provider's bill for services in your accounts, from [Cloud costs](./cloud-costs.md). **Not priced** means nothing prices it yet.

When the same traffic would cost less on another placement the project already uses, the target offers **Move to** that placement, with what it would cost there. Moving changes that target's placement and saves the routes; the next deploy puts it there.

## Traces across placements

The router continues the request's W3C trace context (`traceparent`), or starts one, before calling your app, so one trace covers a request wherever it ran. It also sends `x-forwarded-host` and `x-forwarded-proto`. Headers starting with `x-iw-` belong to the router: any that a request carries are removed before your app sees it, and any your app answers with are removed before the browser sees them.
