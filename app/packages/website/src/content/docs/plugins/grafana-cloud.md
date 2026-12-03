---
title: Grafana Cloud
description: Track Grafana Cloud spend by product and stack from billed usage, chart each stack's active series and ingest, and manage stacks, installed plugins, access policies and tokens, members, and each connected stack's dashboards, alert rules, contact points, data sources and synthetic checks.
sidebar_order: 50
---

Connect Grafana Cloud to see your bill by product and stack, chart each stack's usage, and manage stacks, access and each stack's dashboards and alerts in one place.

## What you can manage

- **Organization**: your Grafana Cloud organization, its plan, and this month's bill so far. The page breaks the bill down by product (usage, included allowance, billable usage and amount) and by stack. The Metrics tab charts the monthly bill by product over the last year. Capacity runway tracks this billing period's metrics series, logs ingested and Grafana users against the amounts your plan includes.
- **Stacks**: every stack with its region, status, plan, Grafana version, dashboards, alerts, active users, active series and logs, traces and profiles usage, plus the Prometheus, Loki, Tempo, Pyroscope and Alertmanager endpoints and user ids (copyable, and available as outputs). Create a stack by picking a name, a slug and a region from the list. Rename it, change its description, labels and delete protection, restart its Grafana, or delete it. The Metrics tab charts active series, samples ingested and discarded, logs ingested, active log streams and traces ingested.
- **Installed plugins**: the catalog plugins installed on each stack, with the installed and latest version. **Update to latest** when an update is available, or uninstall by deleting.
- **Access policies** and **access policy tokens**: every policy with its scopes, the stacks or organization it applies to and its allowed subnets, and every token with its policy, expiry and first and last use. Rename either, turn a policy off and on, or delete. Grafana only shows a token's secret when it is created, so you see token details, not the secret. Deleting a token revokes it at once. Token expiry dates show on the [expiry radar](../features/expiry-radar.md).
- **Members**: the organization's members with their org role and MFA status. Change a member's role or remove them.

Once you **connect** a stack (see below), its own objects are listed too:

- **Dashboards**: with folder and tags, opened in Grafana with one click, and deletable.
- **Alert rules**: Grafana-managed rules with their folder, evaluation group, pending period and no-data and error behaviour. **Pause** and **Resume** them, or delete them.
- **Contact points**: one row per integration (email, Slack, PagerDuty, webhook and so on). Integration settings stay in Grafana.
- **Data sources**: with type and URL. **Test connection** runs Grafana's own health check.
- **Synthetic checks** (with a Synthetic Monitoring access token): job, target, type, frequency, timeout and probes. **Enable** and **Disable** them, or delete them.

## Connect your account

- **Access policy token**: a Grafana Cloud access policy token (`glc_…`). In the Grafana Cloud portal open **Security > Access policies**, create a policy whose realm is your organization, give it the scopes below, then **Add token**. Infrawrench works out the organization from the token, so there is nothing else to fill in.
- **Organization slug** (optional): leave it blank. You only need it if Infrawrench says it cannot tell which organization the token belongs to. It is the part after `grafana.com/orgs/` in your portal address.

![Grafana Cloud Add-account form with the access policy token field filled and the Check credentials panel showing the capability checklist](https://agent-assets.infrawrench.com/docs-screenshots/plugins/grafana-cloud/add-account-check.png)

### Scopes

Run **Check credentials** on the add-account form or the account page. It tests each capability, and its [least-privilege generator](../core-concepts/credential-preflight.md) lists exactly the scopes to give the access policy. The scopes behind each capability:

| Capability                   | Scopes                                                                |
| ---------------------------- | --------------------------------------------------------------------- |
| Organization                 | `orgs:read`                                                           |
| Cost data                    | `orgs:read`                                                           |
| Stacks                       | `stacks:read`, plus `stacks:write` and `stacks:delete` to change them |
| Installed plugins            | `stack-plugins:read`, plus `stack-plugins:write` and `:delete`        |
| Access policies and tokens   | `accesspolicies:read`, plus `accesspolicies:write` and `:delete`      |
| Members                      | `org-members:read`, plus `org-members:write` and `:delete`            |
| Connect stacks automatically | `stack-service-accounts:write`                                        |
| Usage metrics (unconnected)  | `billing-metrics:read`                                                |

If the token is missing a scope, that list keeps what it last showed (or stays empty if it was never read) instead of failing on every refresh, and the rest of the account still works. The desktop app shows the refusal on that list instead. The same goes for a connected stack whose token stops working: its rows stay until you reconnect it.

## Connect a stack

A stack's dashboards, alert rules, contact points and data sources live in the stack's own Grafana, which an access policy token cannot read. Connect each stack you want them for, from its page:

- **Connect stack** creates a service account called `infrawrench` (Admin role) on the stack and a token for it, and stores the token encrypted. It needs the `stack-service-accounts:write` scope. **Reconnect stack** creates a fresh token and replaces the stored one.
- Or **Edit** the stack and paste a **service account token** (`glsa_…`) you created under **Administration > Users and access > Service accounts** in the stack. Admin covers everything here. A Viewer token lists dashboards and data sources but not alert rules or contact points, and cannot pause rules.

For synthetic checks, **Edit** the stack and paste a **Synthetic Monitoring access token** from **Testing & synthetics > Synthetics > Config** in the stack.

Tokens are write-only. They are never shown again, and leaving the field blank on a later edit keeps the stored one.

![Grafana Cloud stack page showing the usage and endpoints sections, the Connect stack button, and the Stack access note](https://agent-assets.infrawrench.com/docs-screenshots/plugins/grafana-cloud/stack.png)

## Cost graphs

Grafana Cloud accounts feed [cost graphs & budgets](../features/cloud-costs.md) from Grafana's own **billed usage**, at your organization's rates:

- **Monthly.** Grafana reports usage charges per calendar month, so each month's charges appear on the 1st of the month. The current month is month to date and keeps updating, as does the previous month until well after it closes. When you first connect, up to 12 months of history are loaded, which is all Grafana keeps.
- **Breakdowns.** Spend is broken down by **product** (Metrics, Logs, Traces, Profiles, k6, IRM, Frontend Observability, Synthetic Monitoring and the rest) as the service, by **stack** as the resource and the `stack` tag, and by the stack's region. Each product's amount is split across stacks using Grafana's own per-stack figures where it has them, and each stack's share of usage otherwise. The split always adds up to exactly what Grafana bills.
- **Usage** comes with each row (GB, active series, VUh, users), so you can chart usage and cost together.

The figures are usage charges only. The platform fee, taxes and any credits are invoiced separately and are not included. Amounts are in US dollars.

![Cost report grouped by service for a Grafana Cloud account, showing Metrics, Logs and Traces stacked by month](https://agent-assets.infrawrench.com/docs-screenshots/plugins/grafana-cloud/cost-by-service.png)

## Export to Terraform

Stacks export to the official `grafana/grafana` provider as `grafana_cloud_stack` blocks with their name, slug, region, description, labels and delete protection, each with its `terraform import` id. Changing `region_slug` recreates a stack, so import and review the plan before applying. See [Export to Terraform](../features/terraform-export.md).

## Tips and limits

- **One access policy token per organization.** Add a second account for a second organization.
- **Unconnected stacks still chart usage** when the token has `billing-metrics:read`.
- **Provisioned alert rules** (from files or Terraform) can be paused here, but provisioning may overwrite the change the next time it runs.
- **Provider status** follows status.grafana.com. Regional incidents are matched to the stacks in that region.

## Quantum readiness

Stack hostnames are listed as endpoints in the quantum readiness inventory.
