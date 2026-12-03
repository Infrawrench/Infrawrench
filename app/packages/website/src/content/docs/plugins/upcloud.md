---
title: UpCloud
description: Manage UpCloud servers, storage, backups, networks, floating IPs, Kubernetes, databases, load balancers and Object Storage, with billed spend per resource, prepaid credits and account limits.
sidebar_order: 6
---

Connect UpCloud with an API token or an API user. You can list, create, edit and act on everything below without leaving the app, and see your billed spend.

## What you can manage

- **Servers**: create from any public or private template with a zone, a plan priced for that zone, a disk size, an SSH key, cloud-init user data, a private network, IPv6 and simple backups. Start, stop, force stop, restart, change the plan (on a stopped server), turn the firewall on or off, add and remove firewall rules, and attach storage. Edit the title, hostname, labels and backup plan. SSH straight in from the server page.
- **Storage**: create MaxIOPS, Standard or HDD storage (encrypted by default, optionally with an automatic backup rule and attached to a server). Grow it, rename it, change its backup rule, back it up now, clone it, attach and detach it. Drag storage onto a server in the same zone to attach it.
- **Backups**: take, restore and delete. Each backup is linked to the storage it protects.
- **Templates**: turn a storage into a private template, rename and delete it. Private templates show up in the server form.
- **Private networks and routers**: create networks with a range, DHCP and an optional router. Rename, relabel and delete them.
- **Floating IPs**: reserve, assign to a server (or drag onto one), unassign and set reverse DNS.
- **Managed Kubernetes**: create clusters with a version, control-plane plan, private network, API allow list and a first node group. Add, resize and delete node groups, remove single nodes, upgrade, and download the kubeconfig. The cluster page opens the Kubernetes tab directly.
- **Managed Databases** (PostgreSQL, MySQL, Valkey, OpenSearch): create with an engine, a plan for that engine, allowed IPs, public access, a maintenance window and termination protection. Edit the title, plan, access, maintenance window and protection. Power off and on, upgrade the version, fork from a point in time, and read the service logs. Users and logical databases are listed under each database. The database page opens a PostgreSQL, MySQL or Valkey tab with the connection filled in.
- **Managed Load Balancers**: create with a plan, private network, listener and backend servers picked from your servers' addresses. Add and remove backend members, start, stop, rename and change the plan.
- **Managed Object Storage**: create services in a region, start or stop them, create and delete buckets, and create users with full S3 access. **Get credentials** on a user creates a new access key and shows its secret once.
- **Account**: prepaid credits, the account currency and the resource limits.

![UpCloud account page showing the Servers section, with section tabs for Kubernetes Clusters, Load Balancers, Managed Databases and Storages](https://agent-assets.infrawrench.com/docs-screenshots/plugins/upcloud/account-page.png)

## Connect your account

Use either:

- **An API token** (recommended): in the UpCloud Control Panel, open **Account**, then **API Tokens**, and create one. It's shown once and lasts at most 365 days. You can restrict it to IP ranges.
- **An API user**: under **People**, create a user with **Allow API connections** ticked, then enter its username and password.

Costs need the **Billing** role. Click **Check credentials** after adding the account to see what the key can reach.

![Add account dialog for UpCloud with the API Token field filled in and the API user fields empty](https://agent-assets.infrawrench.com/docs-screenshots/plugins/upcloud/add-account.png)

## Costs, credits and limits

- You see one row per resource per month, with its zone, plan and labels as tags. The current month updates as it goes and is replaced by the final figure once the month ends.
- Prepaid credits feed the credit burndown.
- Account limits (cores, memory, networks, routers, load balancers, databases, Kubernetes clusters and Object Storage services) are tracked against what the account runs.
- Create forms show each plan's monthly price for the zone you pick.

## Metrics

- Managed Databases: CPU, memory, disk, load, disk I/O and network, per primary node. Capacity runway tracks the primary node's disk use.
- Servers: daily outbound public transfer (UpCloud has no CPU graphs).
- Object Storage: object count and stored size.

## Status

Incidents from [status.upcloud.com](https://status.upcloud.com) show against your resources by zone and product.

## Terraform

Servers, storage, networks, routers, floating IPs, Kubernetes clusters and node groups, databases, load balancers and Object Storage export to the official `UpCloudLtd/upcloud` provider. Servers export without their boot template, so add it before applying.

## Run CI jobs

A UpCloud connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job gets a fresh Cloud Server in the job's `cloud.region` (`de-fra1` when it names none), started with the job's bootstrap as cloud-init user data, and deleted when the job ends:

| `cloud.kind` | Runs on                                                                            | Default `machine`       | Default `image`         |
| ------------ | ---------------------------------------------------------------------------------- | ----------------------- | ----------------------- |
| `vm`         | A Cloud Server cloned from the Ubuntu 24.04 cloud-init template, with a 30 GB disk | `CLOUDNATIVE-2xCPU-4GB` | Ubuntu Server 24.04 LTS |

The server holds no UpCloud credentials. A cloud-init template needs an SSH key, so each server gets a throwaway public key whose private half is never kept, and no password is delivered. When the job ends the server is stopped and deleted with its disk.

As a backstop the server powers itself off when the job's time is up. On the default Cloud Native plan that ends the compute bill, but the disk is billed until it is deleted; Starter and Premium plans bill a stopped server in full. Billing is by the hour. The server has no way to delete itself, so billing stops only when Infrawrench deletes it at the end of the job, or when its cleanup later finds it by label.

UpCloud tokens carry no permissions of their own, so opting in checks with harmless reads: the account, the servers, the zone and the template.

## Limits

- File Storage, network gateways, network peering, server groups and load balancer TLS configuration aren't covered yet.
- A server has to be stopped before you can delete it. Deleting it also deletes its storage (the latest backup is kept).

## Quantum readiness

Load Balancer and Object Storage hostnames are listed as endpoints in the quantum readiness inventory.
