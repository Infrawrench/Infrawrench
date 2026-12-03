---
title: Fly.io
description: Manage Fly apps, machines, volumes, secrets, certificates, IP addresses, and Managed Postgres clusters.
sidebar_order: 8
---

Connect Fly.io to run your machines, watch logs and metrics, and manage volumes, secrets, certificates, IPs and Managed Postgres from one place.

## What you can manage

- Apps (list, view config, create deploy tokens)
- Machines (start, stop, restart, suspend, cordon, state and lifecycle events)
- Volumes (grow, snapshot settings, on-demand snapshots)
- App secrets
- Certificates
- IP addresses (shared and dedicated IPv4, IPv6, Flycast, static egress)
- Managed Postgres clusters

## Connect your account

1. In the Fly.io dashboard, go to **Account > Access Tokens > Create Token**.
2. Fill in the form:
   - **API Token**: the token you just created.
   - **Organization Slug**: your Fly org slug (defaults to `personal`). Tokens are scoped to an organization, so Infrawrench needs to know which one.

![Fly Add-account form with API token and organization slug fields](https://agent-assets.infrawrench.com/docs-screenshots/plugins/fly/add-account.png)

The token is used for machines, metrics and logs.

## Work with machines

- **SSH terminal**: open one on any machine that has `fly ssh` enabled.
- **Regions**: the region pickers always show Fly's current region list.
- **Machine sizes**: when you create a machine, pick a preset (`shared-cpu-1x` up to `performance-16x`) and optionally raise its memory.
- **Machine actions**: Start, Stop, Restart, Suspend (the next start resumes from a memory snapshot), and Cordon or Uncordon (take a machine out of the Fly Proxy's rotation without stopping it).
- **Machine logs**: the **Logs** tab shows the machine's output (stdout and stderr). Switch it to **events** to see lifecycle events, including exit codes.
- **App logs**: an app's **Logs** tab shows the latest output from all its machines, with each line tagged by machine and region.

## Watch metrics

Apps and machines chart CPU, CPU throttling, burst balance and baseline, memory used and available, swap, load, network, disk read and write throughput and IOPS, root disk usage, open file descriptors, HTTP request rate, 5xx rate, p95 response time, p95 connect time, TCP connects and concurrency.

Apps also chart the Fly Proxy edge: request rate, 5xx rate, p95 response time, data in and out, and TLS handshake errors. Volumes chart disk usage.

## Manage volumes, secrets and networking

- **Volumes**: **Edit** grows a volume (volumes can't shrink) and changes automatic snapshots and snapshot retention. **Snapshot Now** takes a snapshot, and the detail view lists the ones you have. Capacity runway tracks each volume's filesystem use against its size.
- **App secrets**: create, update (values are write-only) and delete secrets. Machines pick up a changed secret on their next restart or deploy.
- **Deploy tokens**: export an app-scoped `FLY_API_TOKEN` for CI from an app's credentials menu.
- **Certificates**: request Let's Encrypt certificates for custom hostnames, see their validation state and any DNS errors, and use **Check DNS** to validate again.
- **IP addresses**: allocate shared or dedicated IPv4, IPv6, private Flycast, or a static egress pair for a region, and release them.

## Use Managed Postgres

- Create a cluster: choose region, plan, Postgres version, disk, pooler mode and PostGIS.
- See its sizing, storage and private connection endpoints, plus its databases, users and backups.
- Start a full backup with **Back Up Now**.
- Drag a cluster onto an app to record the attachment in Fly. Attaching doesn't set a `DATABASE_URL` secret, so add one as an app secret.

![Fly Managed Postgres cluster detail view showing the Cluster, Storage, and Connection (private network) sections and the Back Up Now action](https://agent-assets.infrawrench.com/docs-screenshots/plugins/fly/managed-postgres.png)

## Run CI jobs

A Fly.io connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job runs as `cloud.kind` `container` on a Fly Machine of its own, in the job's `cloud.region` (`iad` when it names none):

| `cloud.kind` | Runs on                                  | Default `machine` | Default `image`                               |
| ------------ | ---------------------------------------- | ----------------- | --------------------------------------------- |
| `container`  | A Fly Machine in an app made for the job | `performance-2x`  | `docker.io/library/buildpack-deps:noble-curl` |

A Machine boots the image you name and runs the job as its main process, so the kind is `container` even though Fly runs it in a microVM. `machine` is a size such as `shared-cpu-4x` or `performance-2x`, with the memory after it when you want more than the default (`performance-4x-16gb`). Shared CPUs get 1 GB each by default and performance CPUs 2 GB each, within Fly's limits of 256 MB to 2 GB per shared CPU and 2 to 8 GB per performance CPU.

Each job gets an app named `iwci-` and the job's key, on a private network of its own, so the job reaches the internet and nothing of your organization's other apps or other jobs. The app gets no public IP. The Machine destroys itself when the job ends (`auto_destroy`, never restarted), and a watchdog ends the job at its time limit, so a Machine stops being billed then even if Infrawrench loses track of it. Infrawrench deletes the Machine and its app when the job ends, and again later if that fails. Fly bills a Machine by the second while it runs.

The Machine holds no Fly.io token: it gets the job's script and nothing else of the connection. Use an organization token (`fly tokens create org`); an app deploy token can't create the job's app, and opting in checks that the token can read the organization's apps. Fly has no call that says whether a token may create apps, so that shows at the first job.

Fly.io no longer offers GPU Machines (they were unavailable after August 1, 2026), so `cloud.gpu` is refused.

## Hosting

A Fly.io connection can be a deploy target for Infrawrench Hosting: each release of a service runs on a Fly Machine in the organization, and Infrawrench's router sends it the service's requests over HTTPS. A build's container image runs unchanged; it must have a `linux/amd64` image.

Every release gets a Fly app of its own, named after the service with a short hash of the organization and service and a hash of the release, so a deploy that is retried creates nothing new. The app gets its own `<app>.fly.dev` address with a shared IPv4 and an IPv6 address (both free), the release's image in Fly's registry, the service's variables as Fly secrets, and one Machine. The Machine serves HTTPS on port 443 (port 80 redirects), and Fly Proxy starts it on a request and stops it when it is idle, so a release that gets no traffic costs only its stopped Machine's storage.

Because each release keeps its own address, the release being promoted and the one before it both answer while clients move over. Promoting a release only marks its Machine; the router decides where requests go. Old releases are pruned by deleting their app, with its Machine, addresses and image, but never the release that is marked as promoted. Removing the service deletes every release app it has in the organization.

- **Health checks**: a service with a health check path gets an HTTP check on it; a Machine that doesn't pass within five minutes fails the deploy, naming the check's last output.
- **Start command**: used only when the image has no entrypoint or command of its own.
- **Variables** become Fly secrets on the release's app, never part of the Machine's config. Fly secret names are letters, digits and underscores.
- **Limits**: Fly sets no limit on a request's duration or body size beyond what your app's own server sets, responses stream, and WebSockets stay open. Memory can be set from 256 MB to 16 GB; a Machine gets one shared vCPU for each 2 GB.
- **Private network**: release apps join the organization's default private network, like apps you make yourself, so they reach your other Fly apps over it.

The connection must use an organization token (`fly tokens create org`); an app deploy token can't create apps. Choosing the target lists the organization's apps to check that, and checks the region against Fly's list.

## Tips and limits

- A token scoped to one org won't see apps from another.
- Creating a machine here sets only the common fields (image, region, size, memory). For complex configs (custom init, services, metadata), use `flyctl` and the result shows up here.
- Managed Postgres endpoints live on your organization's private network. You can reach them from your Fly apps or over WireGuard, not from the public internet.
- Logs show the most recent 100 lines from the last 24 hours, the same as `fly logs`. Fly calls that source mostly stable but not officially supported. For search and long retention, [ship logs](https://fly.io/docs/monitoring/exporting-logs/) somewhere else.
- Metrics go back about 15 days.

## Quantum readiness

Certificate hostnames are listed as endpoints in the quantum readiness inventory.
