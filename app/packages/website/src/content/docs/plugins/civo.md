---
title: Civo
description: Manage Civo instances, volumes, Kubernetes clusters, databases, load balancers, firewalls, networks, DNS and Object Stores across every region, with account quotas and this month's usage.
sidebar_order: 6
---

Connect Civo with your account's API key and manage everything you run there. Civo resources live in regions, and you see every region your account can use in one place.

## What you can manage

- **Instances**: create with a region, a size, a disk image, an SSH key, the initial user, a network, a firewall, a public or private-only address (or one of your reserved IPs), an initialization script and tags. Start, stop, reboot, hard reboot, resize, change the firewall, take a snapshot, and enter or leave recovery mode. Edit the hostname, reverse DNS, notes, tags, allowed source IPs and bandwidth limit. SSH straight in as the initial user. The generated password is available as an output.
- **Volumes**: create (optionally attached to an instance), grow, attach and detach. Drag a volume onto an instance in the same region to attach it. You can take and delete **volume snapshots**.
- **Instance snapshots**: take, rename, delete and restore (to a new instance or over the original).
- **Kubernetes**: create K3s or Talos clusters with a version picker, a CNI, a node size and count, a network, a firewall and marketplace applications. Add, resize and delete node pools, remove or recycle individual nodes, install more marketplace applications, change the firewall and upgrade the Kubernetes version when Civo offers one. Download the kubeconfig. The cluster page opens the Kubernetes tab directly.
- **Databases** (MySQL and PostgreSQL): create with an engine version picker, a size, one or three nodes, a network and a firewall. Rename, change the node count and the firewall, take manual backups, set up scheduled backups, and restore from a backup. The database page opens a PostgreSQL or MySQL tab with the connection filled in.
- **Load balancers**: create with backends picked from your instances. Edit the algorithm, traffic policy, session affinity, proxy protocol and connection limit, and change the backends and the firewall.
- **Firewalls**: create (with SSH and web presets, or Civo's default rules), rename, and add or remove inbound and outbound rules. Drag a firewall onto an instance to protect it.
- **Networks**, **reserved IPs** (assign, unassign, or drag onto an instance), **DNS domains and records** (records can track another resource's address), **Object Stores** with a file browser (upload, create folders, delete), **Object Store credentials** and **SSH keys**.
- **Account**: your quota usage and every resource Civo metered this month, in hours.

![Civo account page on the Instances section, showing instances in LON1, NYC1 and FRA1, with Databases, Instances and Kubernetes Clusters counted in the section bar](https://agent-assets.infrawrench.com/docs-screenshots/plugins/civo/account-instances.png)

## Connect your account

1. In the Civo dashboard, click your account name, then **Profile**, then **Security**.
2. Under **API Keys**, create a key. Civo shows it only once.
3. Paste it into Infrawrench.

The key has full access to the account and works in every region.

## Quotas

You see used and limit pairs for instances, vCPUs, memory, disk, volumes, snapshots, public IPs, networks, firewalls and rules, load balancers, object storage and databases. Infrawrench warns you before you run out. To raise a limit, request an increase from the Civo dashboard.

![Civo quota usage on the Quotas page with the vCPU and instance limits](https://agent-assets.infrawrench.com/docs-screenshots/plugins/civo/quotas.png)

## Status

Open issues from [status.civo.com](https://status.civo.com) are matched to your resources by region (LON1, FRA1, NYC1, PHX1, MUM1), and by product where the title names one.

## Terraform

Instances, volumes, Kubernetes clusters and node pools, databases, firewalls, networks, reserved IPs, DNS domains and records, Object Stores, credentials and SSH keys export to the official `civo/civo` provider with their import ids. The provider reads the key from `CIVO_TOKEN`.

## Run CI jobs

A Civo connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job gets a fresh compute instance in the job's `cloud.region` (`LON1` when it names none), started with the job's bootstrap as its startup script, and deleted when the job ends:

| `cloud.kind` | Runs on                                                              | Default `machine` | Default `image` |
| ------------ | -------------------------------------------------------------------- | ----------------- | --------------- |
| `vm`         | A compute instance on the region's default network, with a public IP | `g4s.medium`      | `ubuntu-noble`  |

The instance holds no Civo credentials: no API key and no SSH key. Civo sets a random password that is never read. It joins the default network's firewall, as instances made without one do.

As a backstop the instance powers itself off when the job's time is up. Civo bills a stopped instance exactly like a running one, by the hour, rounded up. The instance has no way to delete itself, so billing stops only when Infrawrench deletes it at the end of the job, or when its cleanup later finds it by tag.

Civo API keys have no scopes, so opting in checks with harmless reads: the instances, the default network, the Ubuntu image and the instance quota.

## Limits

- Civo reports usage in hours but no prices or invoices, so Infrawrench doesn't show Civo spend. The account page lists this month's metered usage instead.
- Civo has no metrics API, so Civo resources have no Metrics tab.
- The load balancer create form offers instances from the default region. If you create one in another region, pick the backends from the load balancer page afterwards.
- Civo can only resize instances up.

## Quantum readiness

SSH key public keys are read for the quantum readiness inventory.
