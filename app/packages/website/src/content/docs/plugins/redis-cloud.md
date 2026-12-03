---
title: Redis Cloud
description: Manage Redis Cloud Pro and Essentials subscriptions and databases, ACLs and private connectivity, with billed cost from the Redis Cloud cost report.
sidebar_order: 50
---

Use this plugin to manage your Redis Cloud account. It's separate from the [Redis](./redis.md) plugin, which connects to one Redis server with a connection string. Every Redis Cloud database opens in that plugin's tab, so the console and key browser are the ones you already know.

## What you can manage

- **Subscriptions**, Pro and Essentials: cloud, region, deployment type, shard count and type, plan, list price per month, payment method. Rename either kind.
  - On Pro, turn public endpoint access on or off, set **maintenance windows** and the **CIDR allow list**, see the pricing lines, and accept or reject **Transit Gateway invitations**.
  - On Essentials, **change plan** to any plan compatible with the subscription.
- **Databases**: memory limit and dataset size, memory used, provisioned throughput, shards, capabilities (modules), replication, persistence, eviction policy, TLS, the default user, allowed source IPs, public and private endpoints, alerts and backup settings. Create, edit, delete, and:
  - **Resize memory** (Pro). You can't go smaller than the data already stored plus 10% headroom. A dry-run option asks Redis Cloud to check the change without applying it. Essentials databases change size through **Change plan size**, which only lists plans that fit your data.
  - **Alerts**: every alert type the database's plan supports, with the ranges Redis Cloud accepts.
  - **Back up now**, to the configured location or a one-off path.
  - **Import data** from S3, Google Cloud Storage, Azure Blob Storage, HTTP, FTP or another Redis database.
  - **Upgrade Redis version**, to the versions Redis Cloud offers for that database.
  - **Tags**, which carry through to the cost report and so to cost allocation here.
  - **Flush** (Pro).
- **Redis tab**: the console and key browser of the [Redis](./redis.md) plugin, signed in as the database's default user. It needs a reachable endpoint. The web app uses the public endpoint, because database connections don't go through a [bastion](../features/bastion-vms.md). For a private endpoint, use the desktop app on a machine inside the network you peered with Redis Cloud.
- **VPC peerings** (AWS and Google Cloud): create with a region picker, edit the routed CIDRs (AWS), delete. Pending peerings tell you what to do on your side.
- **Transit Gateways** (AWS): attach, detach and edit routed CIDRs.
- **Private Service Connect endpoints** (Google Cloud): create (the service is set up for you if the subscription has none), see the gcloud creation and deletion scripts, accept, delete.
- **ACL rules, roles and users**: create and edit each. Roles pick their rule and databases from lists. Users pick their role.
- **Cloud accounts** registered for deploying Pro subscriptions into your own AWS account.
- **Account**: API key owner, payment methods, team members and their roles, and the most recent tasks.

![Redis Cloud database detail page showing the Capacity section, the Right-sizing hint, and the Resize memory, Alerts and Back up now buttons](https://agent-assets.infrawrench.com/docs-screenshots/plugins/redis-cloud/database-detail.png)

## Connect your account

You need two keys, both from **Access Management > API Keys** in the Redis Cloud console. The API is off by default, so turn it on there first.

- **Account key**: identifies your Redis Cloud account.
- **User key**: belongs to one team member and carries their role. Cost data needs **Owner**, **Viewer** or **Billing admin**. Making changes needs **Owner**. If the key has a CIDR allow list, add the address Infrawrench connects from (or your bastion's).

![Redis Cloud Add-account form with the Account Key and User Key fields](https://agent-assets.infrawrench.com/docs-screenshots/plugins/redis-cloud/add-account.png)

## Cost graphs

Redis Cloud accounts feed [cost graphs & budgets](../features/cloud-costs.md) from the Redis Cloud **cost report**, so the amounts are what Redis Cloud bills you:

- Broken down by tier (Pro, Essentials, with network and minimum-charge lines shown separately), region, and the database or subscription each line belongs to. Database tags and the resource name and type come through as tags.
- Each report line covers a period (a Pro database's hours between configuration changes, or an Essentials plan's month), spread evenly across the days in it.
- Monthly network charges for Pro subscriptions take up to 72 hours to appear, so the last few days can still change.
- If the user key's role can't generate reports, you get today's inventory priced at list instead (shard-hours for Pro, the plan price for Essentials), tagged `costBasis: list-price-estimate`, with no earlier history. Use a key with the Owner, Viewer or Billing admin role for billed numbers.

## Metrics

Redis Cloud keeps no metric history, so Infrawrench samples current readings over time. The database Metrics tab combines three sources:

- **Memory used** and **memory used of limit**, for every database.
- **Ops/sec, read and write latency, connections, evictions, expirations, hit ratio, keys and traffic** for Pro subscriptions. These are only reachable through private connectivity, for example a bastion in the peered VPC.
- **Redis ·** series (ops/sec, clients, memory, evictions, hit ratio, command latency), read through the Redis tab's connection. This is what fills the tab for Essentials databases.

Capacity runway tracks each database's memory used against its memory limit.

## Savings and security

- A paid database holding less than 5 MB shows under **Potential savings**.
- A Pro database using under a quarter of its dataset limit shows a **Right-sizing** hint with a smaller size, prefilled in Resize memory.
- The security posture view flags databases that don't require TLS, accept any source IP, or have no persistence, and Pro subscriptions with public endpoint access on.

## Logs

- A database's Logs tab has the **slow log** and the account **system log** filtered to that database.
- The account's Logs tab has the full **system log** and the **session log** (console sign-ins).

## Terraform export

Export to Terraform covers ACL rules, roles and users (passwords as variables), Essentials subscriptions and Pro databases, for the `RedisLabs/rediscloud` provider. Pro subscriptions are left out, since the provider needs the original sizing plan and Redis Cloud doesn't report it.

## Tips & limits

- Changes in Redis Cloud take a moment. Infrawrench waits a few seconds for each one. A resize or import that takes longer says it was submitted, and a refresh shows the result.
- VPC peerings, Transit Gateways and Private Service Connect lists take a few seconds longer to load than the rest.
- Active-Active subscriptions list their peerings. Their per-region Transit Gateway and Private Service Connect setup stays in the Redis Cloud console.
- Redis Cloud allows 400 requests a minute per key.

## Quantum readiness

Database hostnames are listed as endpoints in the quantum readiness inventory.
