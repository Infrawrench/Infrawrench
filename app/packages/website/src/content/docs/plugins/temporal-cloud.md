---
title: Temporal Cloud
description: Track Temporal Cloud spend by namespace from billing reports, chart namespace metrics, and manage namespaces, export sinks, users, service accounts, API keys, Nexus endpoints and connectivity rules.
sidebar_order: 50
---

## What you can manage

- **Namespaces**: create one with a region picker, retention, API key or mTLS authentication and delete protection. Edit the retention period (1 to 90 days), description, delete protection, API key authentication, codec server endpoint, task queue fairness and tags. Each namespace shows its gRPC and web endpoints, regions and replicas, actions-per-second limit, capacity mode and its 7-day actions-per-second average, p90 and p99.
- **Custom search attributes**: add one (name and type, within Temporal Cloud's per-type limits) or rename an existing one. Temporal Cloud doesn't let you remove a custom search attribute, so there's no remove button.
- **High availability**: add a replica region to a namespace, fail a multi-region namespace over to its replica (type the namespace name to confirm), or remove a passive replica.
- **Connectivity rules**: create public (optionally with stable IPs) or private rules (AWS PrivateLink, GCP Private Service Connect, Azure Private Endpoint), see which namespaces use each rule, and choose a namespace's rules from its **Connectivity rules** button.
- **Export sinks**: workflow history export to an S3 or GCS bucket or an Azure Blob container, with health and last export time. Create S3 and GCS sinks here. For any sink, edit the destination, enable or disable, validate access, and delete.
- **Users**: invite by email with an account role, change the role, grant or remove namespace access, and remove the user.
- **Service accounts**: create account-scoped (account role plus namespace access) or namespace-scoped service accounts. Rename, change role and access, delete.
- **API keys**: owner, expiry and state only. Rename, disable or enable, and delete. Keys appear on the expiry radar and the access review, where **Revoke** disables the key.
- **Nexus endpoints**: create with a target namespace and task queue and pick the namespaces allowed to call it. Edit and delete.

## Connect your account

- **API Key**: a Temporal Cloud API key, ideally owned by a service account. Its account role decides what works:
  - **Admin** (or Owner) manages namespaces, identities, Nexus endpoints and connectivity rules.
  - **Owner** or **Finance Admin** is needed for billed cost (billing reports).
- **Metrics API Key** (optional): a service account key with the **Metrics Read-Only** role, for namespace metrics. Leave it empty to use the main key.
- **Plan** and the three **price** fields (optional): only used when cost has to be estimated (see below). Leave them empty to use the published prices.

Use **Check credentials** on the account to see what the key can do.

![Temporal Cloud Add-account form with the API key, metrics key, plan and price fields](https://agent-assets.infrawrench.com/docs-screenshots/plugins/temporal-cloud/add-account.png)

## Costs

Infrawrench uses Temporal Cloud **billing reports** for your real spend. Every charge is attributed to its namespace, broken down by usage (actions, active storage, retained storage, plan and support), and carries the namespace's tags, so tags you set on a namespace become a cost breakdown. Rows are daily for the current and previous two months and monthly before that (up to 11 months back). The current month can change until it closes.

If the key can't create billing reports, or a report doesn't finish in time, the last 90 days are **estimated** instead: daily usage per namespace priced at the published rates (actions at $50 per million, with volume tiers on Business and above; active storage at $0.042 and retained storage at $0.00105 per GB-hour; the plan charge). Estimated rows are tagged `cost_source=estimated` and billed rows `cost_source=billed`, so you can tell them apart in any cost view. Estimates are replaced once a report comes through. Edit the account to set your contracted rates.

## Metrics

A namespace's Metrics tab charts actions per second and the limit, throttled actions, workflow successes, failures, timeouts, cancellations and terminations, open workflows, activity failures, workflow schedule-to-close and service latency percentiles, service errors, task backlog, tasks that found no poller, schedule start delay and replication lag.

Temporal Cloud only reports the latest minute, so history builds up while the namespace is pinned to a dashboard. There's no schedule-to-start latency metric. Task backlog, tasks with no poller and schedule start delay are the closest signals.

![A Temporal Cloud namespace detail page with the Fail over, Add search attribute and Connectivity rules buttons](https://agent-assets.infrawrench.com/docs-screenshots/plugins/temporal-cloud/namespace-detail.png)

## Notes

- Changes in Temporal Cloud take a moment. Slow ones (a new namespace, a failover) may show as activating or updating for a minute.
- A namespace with delete protection on can't be deleted. Turn protection off with **Edit** first.
- You can't turn off API key authentication on a namespace with no mTLS CA certificate, since no client could connect.
- [Export to Terraform](../features/terraform-export.md) writes `temporalio/temporalcloud` resources for namespaces, users, service accounts, Nexus endpoints and connectivity rules.
- The Temporal status page feeds [provider status](../features/provider-status.md) by region.

## Quantum readiness

Namespace hostnames are listed as endpoints in the quantum readiness inventory.
