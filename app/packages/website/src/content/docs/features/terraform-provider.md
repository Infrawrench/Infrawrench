---
title: Terraform provider
description: Manage Infrawrench's own configuration as Terraform resources, including budgets and cost policy, probes and alerts, schedules and freezes, accounts, roles and alert routing.
sidebar_order: 7
---

The Infrawrench Terraform provider lets you manage **Infrawrench's own configuration** in Terraform: cost allocation and reporting, monitoring, the service catalog, lifecycle governance, connected accounts and access control, alert delivery, and Infrawrench Hosting. There are 94 resources and 11 data sources, and each one gets its own plan, drift detection and `terraform import`.

Use it if your team already keeps infrastructure in Terraform and wants the rest of its platform setup to go through the same pull requests and reviews, with a plan that shows exactly what will change.

It does **not** manage your cloud resources. Your cloud provider's Terraform provider creates the database. This one manages the budget that tracks what the database costs, the probe that checks it is up, the schedule that powers it down at night, and the rule that decides who gets paged when it is not.

<insert [A terraform plan output in a terminal showing an infrawrench_budget being updated in place, with the amount_cents and threshold changes highlighted] here>

## Pick the right Terraform feature

Three features have Terraform in the name, and they do different jobs.

| Feature                                   | What it manages                                            | Use it when                                                         |
| ----------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| [Terraform export](./terraform-export.md) | **Your cloud resources**, written out as HCL               | You want to adopt existing resources into Terraform, or leave       |
| [Config as code](./config-as-code.md)     | **A whole organization's configuration**, as one document  | Cloning an org, seeding staging, disaster recovery                  |
| **Terraform provider** (this page)        | **Individual Infrawrench objects**, as Terraform resources | Budgets and cost policy belong in your Terraform repo, under review |

In short: Terraform export gets your resources _out_. Config as code moves a whole org _at once_. The provider manages _one object at a time_, continuously.

You can use them together. Config as code is still the right tool for "make staging look like production in one shot". The provider is the right tool for "the platform team's budget lives in git and changes go through review".

Config as code covers far fewer object types, addresses things by name (so a rename would recreate the object and `terraform import` is impossible), and applies everything at once. The provider works one object at a time, which is what gives you per-resource plans, real imports, and deletes that affect exactly one thing.

## Install

```hcl
terraform {
  required_providers {
    infrawrench = {
      source  = "Infrawrench/infrawrench"
      version = "~> 0.1"
    }
  }
}
```

## Authenticate

```hcl
provider "infrawrench" {
  organization_id = "org_01HXYZABCDEF"
  # api_key comes from INFRAWRENCH_API_KEY
}
```

Every argument can come from an environment variable instead. Do that in CI so the credential never lands in a `.tf` file or a saved plan.

| Argument          | Environment variable   | Default                       |
| ----------------- | ---------------------- | ----------------------------- |
| `base_url`        | `INFRAWRENCH_BASE_URL` | `https://app.infrawrench.com` |
| `api_key`         | `INFRAWRENCH_API_KEY`  | required                      |
| `organization_id` | `INFRAWRENCH_ORG_ID`   | required                      |

Your organization id is in the URL when you're signed in. It starts with `org_`.

### Create an API key

Create the key under **Settings > API keys**. The scope picker has a filter box that matches permission names, so you can paste `costs:` from the table below and tick what you need. Terraform gets the same permissions as the app: a key that can't edit budgets in the app can't edit them through Terraform either.

| Objects                                                                                  | Read             | Write                |
| ---------------------------------------------------------------------------------------- | ---------------- | -------------------- |
| Budgets                                                                                  | `budgets:read`   | `budgets:write`      |
| Cost centres, allocation rules, saved filters, reports, folders, alerts, scenario models | `costs:read`     | `costs:write`        |
| Tag policy                                                                               | `resources:read` | `org:settings:write` |
| Billing rules, cost exports                                                              | `costs:read`     | `org:settings:write` |

Billing rules and cost exports are the odd ones out. Reading them needs only `costs:read`, but changing them needs org settings, so a key with `costs:write` can read them but not change them.

Outside cost, each area uses the same permission as its page in the app:

- `resources:write` for probes, status pages, sleep schedules and log queries
- `metric-alerts:write` for metric alerts
- `dashboards:write` for custom graphs
- `freezes:write` for change freezes
- `bastions:write`, `ssh-keys:write`, `apikeys:write` and `team:role:write` for the access resources
- `org:settings:write` for alert routing, Slack, Teams, the weekly digest and the GitHub issue settings (which read with `github-issues:read`)
- `org:settings:write` for the quantum readiness settings and endpoints (the endpoints read with `resources:read`)

The full table is in the provider's README.

Two things to watch:

- Alert routing, Slack, Teams and the digest have **no separate read permission**. Even reading them needs `org:settings:write`, so a read-only key can't refresh them.
- An account needs three permissions: `accounts:write` to connect it, `secrets:write` to rotate its credentials, and `accounts:delete` to disconnect it.

The picker doesn't offer `apikeys:write` or `team:role:write`, because a key holding them would be refused anyway (see below).

### Two resources need a signed-in credential

An API key can manage everything in the provider except two things, whatever scopes you give it:

| Resource              | With an API key        | Why                                                                                 |
| --------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `infrawrench_api_key` | Closed entirely        | A key that can mint keys can mint a longer-lived one and outlive its own revocation |
| `infrawrench_role`    | Readable, not writable | A key shouldn't create lasting permissions for other people                         |

`infrawrench_role_default_dashboard` is not restricted. It only sets where a role's members land, and the dashboard has to be shared with the role already, so it grants nothing. It needs `org:settings:write`, which a key can hold.

If you manage API keys or roles in Terraform, keep them in a separate Terraform root that a person applies while signed in with a WorkOS access token. If a key hits this restriction, the provider tells you which resource is affected.

![The Create API Key dialog under Settings \> API keys, filter box containing "costs:", with Costs (read) and Costs (write) ticked and the selected-count showing 2](https://agent-assets.infrawrench.com/docs-screenshots/features/terraform-provider/create-api-key-costs-scopes.png)

## A worked example

One file with a saved filter, the cost centre it feeds, the rule that allocates to it, a budget, and an alert.

````hcl
```hcl
resource "infrawrench_saved_filter" "platform" {
  name        = "Platform team"
  description = "Everything tagged team=platform, across every provider."

  filter {
    dimension = "tag"
    tag_key   = "team"
    op        = "in"
    values    = ["platform"]
  }
}

resource "infrawrench_cost_centre" "platform" {
  name        = "Platform"
  description = "Shared infrastructure owned by the platform team."
}

resource "infrawrench_allocation_rule" "platform_tag" {
  cost_centre_id = infrawrench_cost_centre.platform.id
  priority       = 100

  match {
    tag_key   = "team"
    tag_value = "platform"
  }
}

resource "infrawrench_budget" "platform" {
  name            = "Platform monthly"
  amount_cents    = 4500000
  currency        = "USD"
  saved_filter_id = infrawrench_saved_filter.platform.id
  cost_basis      = "amortized"

  threshold {
    type    = "actual"
    percent = 80
  }

  threshold {
    type    = "forecast"
    percent = 100
  }
}

resource "infrawrench_cost_alert" "platform_spike" {
  name              = "Platform week-on-week spike"
  cadence           = "weekly"
  direction         = "increase"
  threshold_percent = 25

  filter {
    dimension = "tag"
    tag_key   = "team"
    op        = "in"
    values    = ["platform"]
  }
}
````

````

Don't type account ids by hand. Read them with a data source instead:

```hcl
```hcl
data "infrawrench_accounts" "aws" {
  plugin_id = "aws"
}

resource "infrawrench_allocation_rule" "first_aws_account" {
  cost_centre_id = infrawrench_cost_centre.platform.id
  priority       = 200

  match {
    account_id = data.infrawrench_accounts.aws.accounts[0].id
  }
}
````

````

## Monitoring, schedules and access

The same file can hold the monitoring, governance and alert setup you'd otherwise click together in the app.

```hcl
```hcl
# One rule written once covers every instance the team creates afterwards:
# resources are selected by query, never by id.
resource "infrawrench_metric_alert" "cpu" {
  name        = "Platform CPU sustained"
  tag_key     = "team"
  tag_value   = "platform"
  metric_key  = "CPU %"
  comparator  = ">"
  threshold   = 90
  for_minutes = 20
}

resource "infrawrench_probe" "api" {
  name = "API health"
  url  = "https://api.example.com/health"
}

resource "infrawrench_status_page" "public" {
  title     = "Acme status"
  published = true

  component {
    probe_id = infrawrench_probe.api.id
    label    = "API"
  }
}

# A custom graph is source code, so it lives beside the rest of your source code.
resource "infrawrench_custom_graph" "burn" {
  name   = "Platform burn"
  source = file("${path.module}/graphs/burn.ts")
}

# A permission set whose diff is the point: adding a grant is a reviewed line.
resource "infrawrench_role" "finance" {
  name        = "Finance"
  description = "Read spend, own budgets, touch nothing else."
  permissions = ["costs:read", "budgets:read", "budgets:write", "invoices:read"]
}
````

````

Powering a development machine down outside working hours is an easy saving that nobody remembers to do by hand. Look the resource up rather than hard-coding its id:

```hcl
```hcl
data "infrawrench_resources" "api" {
  account_id       = data.infrawrench_accounts.aws.accounts[0].id
  resource_type_id = "ec2_instance"
  name_contains    = "api"
}

resource "infrawrench_schedule" "api_nights" {
  resource_id  = data.infrawrench_resources.api.resources[0].id
  account_id   = data.infrawrench_resources.api.resources[0].account_id
  days_of_week = [1, 2, 3, 4, 5]
  stop_time    = "19:00"
  start_time   = "08:00"
  timezone     = "Europe/Berlin"
}
````

````

<insert [A terraform plan output showing infrawrench_schedule and infrawrench_probe resources being created, with the projected monthly saving visible in the plan] here>

### Set up alert routing

[Alert routing](./alert-routing.md) is one resource holding an ordered list of rules, because order matters: rules are checked top to bottom and the first match wins, unless a rule sets `continue_on_match`.

```hcl
```hcl
data "infrawrench_slack_installations" "workspace" {}

resource "infrawrench_slack_channel" "platform" {
  installation_id = data.infrawrench_slack_installations.workspace.installations[0].id
  channel_id      = "C0123456789"
  channel_name    = "platform-alerts"
}

resource "infrawrench_alert_routing" "org" {
  rule {
    name = "Spend goes to the platform channel"

    condition {
      field  = "trigger"
      op     = "in"
      values = ["budgetAlerts", "anomalyAlerts", "costChangeAlerts"]
    }

    destination {
      kind       = "slack"
      channel_id = infrawrench_slack_channel.platform.id
    }
  }

  rule {
    name = "Anything critical also wakes phones"

    condition {
      field    = "severity"
      op       = "gte"
      severity = "critical"
    }

    destination {
      kind = "push"
    }

    # Held overnight, not dropped. A held alert is delivered when the window
    # closes, and critical is exempt from the hold entirely.
    quiet_hours {
      timezone        = "Europe/Berlin"
      start_minute    = 1320 # 22:00
      end_minute      = 420  # 07:00, an overnight window
      days            = [1, 2, 3, 4, 5]
      urgent_override = "critical"
    }

    # Nobody acknowledged in fifteen minutes? Widen it.
    escalation {
      after_minutes = 15

      destination {
        kind       = "slack"
        channel_id = infrawrench_slack_channel.platform.id
      }
    }
  }

  rule {
    name = "Swallow drift chatter"

    condition {
      field  = "trigger"
      op     = "in"
      values = ["resourceDrift"]
    }
    # No destination: an enabled rule with nowhere to go silences the category
    # without deleting the rules that would otherwise catch it.
  }
}
````

````

You can't connect the Slack workspace itself from Terraform, because it's an OAuth sign-in. Install the app once under **Settings > Alerts**, then read the installation with `data.infrawrench_slack_installations`.

**Import before you take over routing.** Each apply replaces the whole routing table, so the resource has to hold **every** field a rule can have, including quiet hours and escalation policies you set up in the app earlier. Import the resource first and check what comes back. Anything your configuration leaves out is cleared on the next apply.

### Send alert email

[Email alerts](./email-alerts.md) can reach people in two ways, and you set both up here:

- A routing rule can use an `email-member` destination (a member, by `user_id`) or an `email-address` destination (a literal `address`).
- Budgets, cost change alerts, and the anomaly and efficiency alert settings also take `email_member_ids` and `email_addresses`. These are emailed **in addition to** whatever the routing rules decide, whether or not a rule matched, and quiet hours never hold them.

Read member ids from `data.infrawrench_members` rather than pasting them. A member named by id is emailed at their current login address, so if their address changes, alerts follow them.

```hcl
```hcl
data "infrawrench_members" "finance_lead" {
  email = "dana@example.com"
}

resource "infrawrench_alert_email_settings" "this" {
  external_policy = "member-domains"
  allowed_domains = ["partner-agency.com"]
}

resource "infrawrench_budget" "platform" {
  name         = "Platform"
  amount_cents = 500000

  threshold {
    type    = "actual"
    percent = 90
  }

  email_member_ids = [data.infrawrench_members.finance_lead.members[0].id]
  email_addresses  = ["finance@partner-agency.com"]
}
````

````

A literal address has to pass your organization's external-address policy, which `infrawrench_alert_email_settings` manages. Under `member-domains` (the default) the address must be on a domain a member signs in with, or one listed in `allowed_domains`.

The recipient attributes are optional. If you leave them out, whatever is set in the app stays as it is. Write `[]` to clear a list. Email has no acknowledge button, so a rule routed only to email always escalates.

## Bring existing objects under Terraform

Every object with an id can be imported:

```sh
terraform import infrawrench_budget.platform      b1f2c3d4-...
terraform import infrawrench_cost_centre.platform 9a8b7c6d-...
terraform import infrawrench_probe.api            2c3d4e5f-...
terraform import infrawrench_role.finance         1a2b3c4d-...
````

You'll find the id in the URL when you open the object in the app, and in the `--json` output of the [CLI](./cli.md).

**Organization-wide settings** (things there is only ever one of, with no id of their own) import under your organization id:

```sh
terraform import infrawrench_tag_policy.this       org_01HXYZABCDEF
terraform import infrawrench_alert_routing.org     org_01HXYZABCDEF
```

That covers [tag policy](./tag-policy-and-showback.md), [tag key settings](./tag-keys.md), [alert routing](./alert-routing.md), currency settings, the [anomaly](./cost-anomaly-alerts.md) and [efficiency](./commitment-and-unit-cost-alerts.md) alert settings, [realized savings](./realized-savings.md) measurement, the drift, expiry and posture alert settings, the [vulnerability](./vulnerabilities.md) alert settings, [session recording](./session-recording.md), the [alert email](./email-alerts.md) policy, the [weekly digest](./weekly-digest.md), the [Jira](./jira.md) and [Linear](./linear.md) connections, and the [GitHub issue](./github-issues.md) settings.

Two resources import under something other than their own id. A [report notification](./cost-reports.md) belongs to its report, so it takes `<report-id>/<notification-id>`. A workflow schedule takes the id of its [workflow](./workflows.md).

**Hosting objects** belong to their project. A hosting project imports by its id; a service, preview environment, variable or custom domain takes `<project-id>/<id>`, and an environment's routes take `<project-id>/<environment-id>`:

```sh
terraform import infrawrench_hosting_project.shop   <project-id>
terraform import infrawrench_hosting_service.web    <project-id>/<service-id>
terraform import infrawrench_hosting_routes.prod    <project-id>/<environment-id>
```

### Secrets don't come back on import

Some resources hold secrets that can never be read back. You can import them, but not recover the secret. After importing, put the secret back in your configuration. Where an empty credential means "keep the stored one", you can leave it out instead.

| Resource                         | Not recoverable                   | What you can still read              |
| -------------------------------- | --------------------------------- | ------------------------------------ |
| `infrawrench_cost_export`        | access key, secret, webhook URL   | `has_credentials`, `credential_hint` |
| `infrawrench_account`            | the whole `credentials` map       | nothing                              |
| `infrawrench_api_key`            | `key`, returned once, at creation | `prefix`                             |
| `infrawrench_ssh_key`            | `private_key`, returned once      | `public_key`, `fingerprint`          |
| `infrawrench_bastion`            | `token`, returned once            | `token_prefix`                       |
| `infrawrench_msteams_webhook`    | `url`                             | `url_hint`                           |
| `infrawrench_event_subscription` | `signing_secret`, returned once   | `secret_hint`                        |
| `infrawrench_jira_integration`   | `api_token`                       | `token_hint`                         |
| `infrawrench_linear_integration` | `api_key`                         | `key_hint`                           |
| `infrawrench_hosting_variable`   | `value` when `secret = true`      | `kind`, and whether one is set       |

Since these values are never returned, Terraform can't detect drift on them.

### Keep your state file safe

[`infrawrench_api_key`](../team-and-billing/api-keys.md), `infrawrench_ssh_key` in generate mode, and `infrawrench_bastion` each write a credential into your Terraform state in plaintext, because it's only returned once.

Only use them with a state backend you'd trust with any other secret: encrypted, access-controlled, and not a local file in a repository. Where you can, pipe the value straight into the secret store that uses it rather than into a Terraform output.

## What's managed

### Cost allocation and reporting

| Resource                                | Manages                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `infrawrench_budget`                    | [Budgets](./cloud-costs.md#budgets): spend or usage, any period, nested                              |
| `infrawrench_cost_centre`               | [Cost centres](./tag-policy-and-showback.md)                                                         |
| `infrawrench_allocation_rule`           | The rules that map spend onto cost centres                                                           |
| `infrawrench_tag_policy`                | [Required tags](./tag-policy-and-showback.md) and their enforcement                                  |
| `infrawrench_saved_filter`              | [Saved cost filters](./cloud-costs.md)                                                               |
| `infrawrench_savings_view`              | [Saved views over savings findings](./savings-findings.md)                                           |
| `infrawrench_cost_report`               | [Cost reports](./cost-reports.md)                                                                    |
| `infrawrench_resource_report`           | [Resource reports](./resource-reports.md): inventory tables with per-resource cost                   |
| `infrawrench_commitment_report`         | [Commitment reports](./commitment-reports.md): coverage, utilization and savings over time           |
| `infrawrench_cost_report_folder`        | Report folders                                                                                       |
| `infrawrench_cost_report_notification`  | Scheduled delivery of a report to Slack, Teams or email                                              |
| `infrawrench_cost_report_anomaly_alert` | A report's own [anomaly alert](./cost-reports.md#anomaly-alerts-for-a-report)                        |
| `infrawrench_cost_forecast`             | [Named forecasts](./cost-forecasts.md) on a report: scenario models and a driver metric              |
| `infrawrench_dashboard_notification`    | Scheduled delivery of a [dashboard](./dashboard.md) as a PDF to Slack, Teams or email                |
| `infrawrench_cost_canvas`               | Cost canvases: report pages of text, KPIs, charts and tables, kept in code once vetted               |
| `infrawrench_cost_canvas_notification`  | Scheduled delivery of a cost canvas as a PDF to Slack, Teams or email                                |
| `infrawrench_cost_alert`                | [Cost change alerts](./cost-change-alerts.md)                                                        |
| `infrawrench_cost_annotation`           | Notes pinned to a date on cost charts                                                                |
| `infrawrench_scenario_model`            | [Scenario models](./scenario-models.md)                                                              |
| `infrawrench_billing_rule`              | [Billing rules](./billing-rules.md)                                                                  |
| `infrawrench_cost_export`               | [Scheduled cost exports](./cost-exports.md)                                                          |
| `infrawrench_business_metric`           | [Unit-cost](./unit-costs.md) denominators, label mappings and alert thresholds; not the values       |
| `infrawrench_business_metric_importer`  | A metric's [scheduled importer](./unit-costs.md#import-on-a-schedule) from an account                |
| `infrawrench_managed_account`           | [Managed accounts](./managed-accounts.md) an MSP bills                                               |
| `infrawrench_billing_profile`           | [Billing profiles](./managed-accounts.md#billing-profiles): invoice addressee, tax, terms, numbering |
| `infrawrench_currency_settings`         | The organization's display currency, automatic ECB rates and their basis                             |
| `infrawrench_exchange_rate`             | One stated rate, effective from a day                                                                |
| `infrawrench_anomaly_settings`          | [Anomaly detection](./cost-anomaly-alerts.md) thresholds                                             |
| `infrawrench_anomaly_suppression`       | Expected-spend windows that keep known patterns from raising anomaly alerts                          |
| `infrawrench_efficiency_alert_settings` | [Commitment and unit-cost alert](./commitment-and-unit-cost-alerts.md) thresholds                    |
| `infrawrench_realized_savings_settings` | How [realized savings](./realized-savings.md) are measured                                           |
| `infrawrench_seat_settings`             | How long a [SaaS seat](./saas-seats.md) may go unused before it is flagged                           |
| `infrawrench_ai_request_source`         | Request-log sources for [AI attribution](./ai-attribution.md)                                        |
| `infrawrench_ai_attribution_dimension`  | The caller dimensions [AI attribution](./ai-attribution.md) splits spend by                          |
| `infrawrench_custom_cost_source`        | [Custom cost sources](./custom-cost-sources.md) for uploaded CSV and FOCUS spend                     |
| `infrawrench_virtual_tag`               | [Virtual tags](./virtual-tags.md) and their ordered rules                                            |
| `infrawrench_tag_key_settings`          | [Hidden and preferred tag keys](./tag-keys.md) across every tag picker                               |

### Monitoring

| Resource                    | Manages                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `infrawrench_probe`         | [Synthetic probes](./synthetic-probes.md)                                               |
| `infrawrench_heartbeat`     | [Heartbeat monitors](./heartbeat-monitors.md)                                           |
| `infrawrench_slo`           | [SLOs and error budgets](./slos.md)                                                     |
| `infrawrench_status_page`   | [Public status pages](./status-pages.md) and their components                           |
| `infrawrench_metric_alert`  | [Metric threshold alerts](./metric-alerts.md)                                           |
| `infrawrench_log_query`     | [Log workspace](./log-workspace.md) saved queries and match alerts                      |
| `infrawrench_custom_graph`  | [Custom graphs](./custom-graphs.md), source and all                                     |
| `infrawrench_dora_settings` | What [Delivery (DORA metrics)](./dora-metrics.md) counts as production and as a failure |

### Service catalog

| Resource                | Manages                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `infrawrench_service`   | [Services](./services.md): owners, tier, links, budget and the rules that pick members     |
| `infrawrench_scorecard` | [Scorecards](./services.md#scorecards): weighted checks and the levels services are graded |

### Lifecycle governance

| Resource                                   | Manages                                                                                       |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `infrawrench_schedule`                     | [Sleep schedules](./sleep-schedules.md)                                                       |
| `infrawrench_change_freeze`                | [Change freezes](../team-and-billing/change-freeze.md)                                        |
| `infrawrench_drift_alert_settings`         | What the [change timeline](./change-timeline.md) notifies about                               |
| `infrawrench_expiry_alert_settings`        | [Expiry radar](./expiry-radar.md) lead time                                                   |
| `infrawrench_extended_support_settings`    | [Extended support](./extended-support.md) alert and look-ahead                                |
| `infrawrench_idle_finding_settings`        | [Idle resource](./idle-resources.md) rules, thresholds and lookback window                    |
| `infrawrench_posture_alert_settings`       | Whether [posture findings](./posture-checks.md) notify                                        |
| `infrawrench_vulnerability_alert_settings` | Which [vulnerability findings](./vulnerabilities.md) notify, and from what severity           |
| `infrawrench_crypto_settings`              | [Quantum readiness](./quantum-readiness.md): whether endpoints are probed, review severity    |
| `infrawrench_crypto_endpoint`              | An endpoint added by hand for [quantum readiness](./quantum-readiness.md#endpoint-probes)     |
| `infrawrench_compliance_control`           | A [compliance](./compliance.md) control's applicability, justification, owner and notes       |
| `infrawrench_compliance_pack_schedule`     | Scheduled [evidence pack](./compliance.md) delivery to email, Slack or Teams                  |
| `infrawrench_session_recording_settings`   | [Session recording](./session-recording.md) and retention                                     |
| `infrawrench_network_flow_settings`        | Whether [network flow costs](./network-costs.md) are collected                                |
| `infrawrench_kubernetes_network_settings`  | A cluster's billed source for [Kubernetes network costs](./kubernetes-costs.md#network-costs) |
| `infrawrench_kubernetes_efficiency_report` | Saved [Kubernetes efficiency reports](./kubernetes-efficiency.md)                             |
| `infrawrench_network_flow_report`          | [Network flow reports](./network-flow-reports.md): bytes and estimated cost by flow pair      |

### Accounts and access

| Resource                             | Manages                                                                                                                             |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `infrawrench_account`                | Connected [cloud accounts](../core-concepts/resources-and-accounts.md)                                                              |
| `infrawrench_bastion`                | [Bastion agent](./bastion-vms.md) enrollments                                                                                       |
| `infrawrench_role`                   | Custom [roles and permissions](../team-and-billing/roles-and-permissions.md)                                                        |
| `infrawrench_jit_access_policy`      | [Just-in-time access](./just-in-time-access.md) policies: which cloud roles may be requested, for how long, and who approves        |
| `infrawrench_cost_visibility_scope`  | [Cost visibility](../team-and-billing/cost-visibility.md) scopes on roles, members and API keys                                     |
| `infrawrench_object_sharing`         | [Sharing](../team-and-billing/cost-visibility.md#sharing-reports-and-dashboards) on a cost report, folder, cost canvas or dashboard |
| `infrawrench_role_default_dashboard` | The [default dashboard](./dashboard.md#default-dashboards) for a built-in or custom role                                            |
| `infrawrench_api_key`                | [API keys](../team-and-billing/api-keys.md)                                                                                         |
| `infrawrench_ssh_key`                | [SSH keys](../team-and-billing/ssh-keys.md), imported or generated                                                                  |
| `infrawrench_ssh_snippet`            | Saved [SSH fan-out](./ssh-fanout.md) commands                                                                                       |
| `infrawrench_workflow_schedule`      | The cron on an existing [workflow](./workflows.md)                                                                                  |

### Alert delivery

| Resource                               | Manages                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `infrawrench_alert_routing`            | The whole ordered [alert routing](./alert-routing.md) table, quiet hours and escalation policies included                                                    |
| `infrawrench_on_call_schedule`         | An [on-call rotation](./on-call.md) a routing rule can name as a destination                                                                                 |
| `infrawrench_slack_channel`            | [Slack](./slack-alerts.md) channels as destinations                                                                                                          |
| `infrawrench_msteams_webhook`          | [Teams](./teams-alerts.md) webhooks as destinations                                                                                                          |
| `infrawrench_event_subscription`       | [Event subscriptions](./event-subscriptions.md): org events to a signed webhook, an EventBridge bus or a Pub/Sub topic                                       |
| `infrawrench_alert_email_settings`     | The external-address policy for [alert email](./email-alerts.md)                                                                                             |
| `infrawrench_digest_settings`          | When the [weekly digest](./weekly-digest.md) is sent                                                                                                         |
| `infrawrench_digest_recipient`         | An email address the digest goes to                                                                                                                          |
| `infrawrench_paging_provider_settings` | Mirroring a [paging provider's](./on-call.md#paging-providers) incidents into Infrawrench                                                                    |
| `infrawrench_jira_integration`         | The [Jira](./jira.md) connection                                                                                                                             |
| `infrawrench_linear_integration`       | The [Linear](./linear.md) connection                                                                                                                         |
| `infrawrench_github_issue_settings`    | Filing findings as [GitHub issues](./github-issues.md): default repository, routes, labels, and the Terraform sources pull requests edit                     |
| `infrawrench_pr_check_repository`      | [Pull request checks](./pr-checks.md) on one repository: on/off, the summary comment, the cost threshold and its conclusion, and the directories it looks in |

### Hosting

| Resource                          | Manages                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `infrawrench_hosting_project`     | A hosting project and its production environment: repository, production branch, location and skew window                  |
| `infrawrench_hosting_service`     | A service in a project: shape, build, port, health check, cron schedule, placement and scaling                             |
| `infrawrench_hosting_environment` | A preview environment that follows a branch, with its own location and skew window                                         |
| `infrawrench_hosting_routes`      | The whole ordered route table of one environment: which host and path go to which services, with weights and fallbacks     |
| `infrawrench_hosting_variable`    | An environment variable for a project, an environment or one service: plain, secret, or a reference to a database's output |
| `infrawrench_hosting_domain`      | A custom hostname for an environment, with the DNS records to create for it and its verification status                    |

The provider manages a project's configuration, not its deploys: pushing to the branch, the app and the [CLI](./cli.md) ship releases. Databases are set up in the app; a variable can point at one with `database_id` and `database_output`.

### Data sources

| Data source                       | Reads                                                                               |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `infrawrench_accounts`            | Connected accounts, for resolving account ids                                       |
| `infrawrench_plugins`             | Available plugins, for resolving plugin ids                                         |
| `infrawrench_cost_centres`        | Cost centres, including ones not managed by Terraform                               |
| `infrawrench_resources`           | Synced resources, for resolving a probe or schedule target                          |
| `infrawrench_permissions`         | The permission catalogue roles and keys grant from                                  |
| `infrawrench_slack_installations` | Connected Slack workspaces                                                          |
| `infrawrench_members`             | Current members and their login addresses, for alert email                          |
| `infrawrench_service`             | One service by id or slug, with its current member count                            |
| `infrawrench_hosting_project`     | One hosting project by id or slug, with its environments, services and domains      |
| `infrawrench_hosting_placements`  | Where a hosting service can run, with each place's limits, regions and memory sizes |
| `infrawrench_hosting_locations`   | The metros, areas and jurisdictions a hosting location can name                     |

## Good to know

**Objects deleted outside Terraform come back.** If someone deletes a budget in the app, the next plan shows it as needing to be created again rather than failing.

**Live figures aren't in state.** A budget's month-to-date spend, an alert's last-fired time, a probe's uptime and an export's last run don't appear as Terraform attributes, since they change constantly. Read them from the app, the [CLI](./cli.md), or the [API](../team-and-billing/openapi.md).

**Organization-wide settings aren't really destroyed.** There is always exactly one of each, so `terraform destroy` can't remove them. Here's what happens instead:

- The cost settings (including how [realized savings](./realized-savings.md) are measured) and [alert routing](./alert-routing.md) **go back to their defaults**.
- Currency settings **clear the display currency** and turn automatic rates off, which turns conversion off. Your stated exchange rates are kept, so you can turn it back on without re-entering them.
- [Session recording](./session-recording.md) is **left running**, so deleting a resource block never quietly switches off an audit control.
- The drift, expiry, posture and vulnerability alert settings are **left as they are**.
- The [alert email](./email-alerts.md) policy **goes back to `member-domains`** with no extra domains.
- [Network flow collection](./network-costs.md) is **turned off**, because it runs queries your cloud provider bills to your account.

**Destroying a hosting project takes everything with it.** Its environments, services, routes, variables and domains go with it, and its addresses stop serving. Databases Infrawrench provisioned for it are kept for seven days and then deleted; databases in your own accounts are detached, never deleted. Deleting a project or a preview environment needs `hosting:deploy`, not just `hosting:write`.

**Some deletes are refused.** Saved filters and scenario models that something still uses can't be deleted, and the error names what's using them. The same goes for a role members still hold and a managed account with invoices against it. Repoint or reassign first.

**Some things can't be changed in place.** A probe's linked resource, a schedule's resource and account, and a Slack channel's workspace can't be updated, so Terraform replaces the object instead. The plan says so. Read it before applying to a bastion: replacing one means a new enrollment token, and the agent has to be restarted with it.

**Credentials are marked sensitive.** Export keys, account credentials, API keys, SSH private keys, bastion tokens, webhook URLs and hosting variable values never show in plan output in plaintext. They are in state, though (see above).

**Billing rule amounts are in whole currency units.** Everything else in Infrawrench uses cents, but a fixed billing rule's `amount` is in dollars.

**Custom graph source isn't checked at plan time.** A graph whose source doesn't compile is still saved, and fails when it renders.

## Related

- [Config as code](./config-as-code.md): move a whole organization's configuration as one document
- [Terraform export](./terraform-export.md): write your cloud resources out as HCL
- [The CLI](./cli.md): the same objects from a terminal
- [HTTP API](../team-and-billing/openapi.md): the API the provider uses
