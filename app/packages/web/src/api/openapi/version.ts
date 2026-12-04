/**
 * The published API version.
 *
 * This one number drives the entire release pipeline. It is stamped into
 * `openapi.json`, becomes the version of all nine generated SDK packages, and
 * is what CI compares against the `sdk-v*` tags to decide whether to publish.
 * **Nothing ships until it changes.**
 *
 * Bump it in the same change as any user-visible API change: a new route, a
 * changed request or response shape, a new required field, a removed one.
 * Semver is against the HTTP surface, not the server's internals:
 *
 * - **patch**: additive fixes a client cannot observe as a break
 * - **minor**: new routes, new optional fields, new enum members
 * - **major**: anything an existing client could break on
 *
 * Adding or removing a plugin changes the `pluginId` / `resourceTypeId` enums,
 * which is a real change to the published surface; that counts.
 */
// 1.7.0: new `commitment_covered_usage` member on the CostChargeType enum
// (additive enum widening, on cost queries and cost exports).
// 1.8.0: the cost and FinOps completion pass; business metrics and unit
// costs, report annotations, nested cost centres, scenario models, billing
// rules, managed accounts and invoicing; plus API-key authentication across
// the org route tree and audit entries that name the key. All additive.
// 1.9.0: invoice delivery, and commitment-expiry, idle-commitment and
// unit-cost-regression alerts (new routes, new schemas, three new alert
// trigger enum members). All additive.
// 1.10.0: network flow cost attribution, anomaly acknowledgement, and the
// Kubernetes storage / load-balancer / control-plane allocation (new routes,
// new schemas, additive fields on CostAnomaly and CostAnnotation).
// 1.12.0: the quota & limit radar; provider quota utilisation, trend and an
// exhaustion alert (new /quotas routes and schemas, a new `quotaAlerts` alert
// trigger, and `quotas` on the TabTarget kind enum, without which a persisted
// Quotas tab is silently dropped on reload). All additive.
// 1.13.0: the blast-radius impact report; one new read route answering "what
// breaks if I delete this?" from the dependency graph, network flow
// attribution and the org objects that name a resource. Additive.
// 1.14.0: shared consoles; pair-on-prod for a live cloud SSH session. Eleven
// new routes under `/shared-consoles`, a `Shared consoles` tag, and two
// additive fields on SessionRecording (`sharedConsoleId`, `participants`) that
// attribute a shared session to everyone who was on it. All additive.
// 1.15.0: incident mode; declared operational incidents (`/incidents` CRUD,
// notes, the joined timeline and the postmortem export), the `incidents` tab
// kind on TabTarget, the `incidentAlerts` routing trigger, and `notices` on the
// public status-page payload. All additive.
// 1.16.0: the cross-cloud access review; the principals inside the customer's
// clouds (IAM users and roles, service accounts, app registrations, bindings,
// long-lived keys). Four new routes, a CSV/JSON evidence export, and a new
// "access-review" member on the workspace TabTarget enum. All additive.
// 1.17.0: reverting a change-timeline event; a dry-run plan and an apply on
// `/changes/{changeId}/revert`, plus an additive `revertedAt` on both change
// feed entry schemas. All additive.
// 1.18.0: cost per change / cost per deploy; a batched change-impact query,
// a per-deploy breakdown, and a route that pins either finding onto the cost
// charts as an annotation. Three new routes, no existing shape changed.
// 1.19.0: backup & restore coverage; the `/backups` feed and `/backups/policies`
// CRUD, plus a `backups` member on the TabTarget enum. All additive.
// 1.20.0: IaC reconciliation; the five `/iac/*` routes, the `iac:read` /
// `iac:write` permissions, and a new `iac` member on the workspace TabTarget
// kind enum. All additive.
// 1.21.0: ephemeral environments; capture a set of resources as a
// parameterised template, stamp copies out with a mandatory TTL, and tear them
// down (new `/environments` route family, new schemas, and a new
// `environments` member on the TabTarget kind enum). All additive.
// 1.22.0: `status-pages` on the TabTarget kind enum; status pages are their
// own workspace tab rather than a section of Probes, and without the enum
// member a persisted Status pages tab is silently dropped on reload. Additive.
// 1.23.0: workflow typings as a published route; GET
// `/workflows/{id}/typings` with an optional `enrich` query (static first paint
// vs live create-field unions). Additive.
// 1.24.0: reusable organization-level workflow secret metadata, write-only
// values, per-workflow assignment routes, and the human-only chat secret
// handoff endpoint. All additive.
// 1.25.0: chat `ask_question` answer route; the in-app agent can pause for a
// selection (with Other) or a textarea and resume once the user submits.
// 1.26.0: agent auth; anonymous registration (`POST /api/agent/identity`), the
// 24-hour trial workspace it opens, the claim ceremony (`/identity/claim` plus
// the session-authed `/api/agent/claim` and `/api/agent/claim/lookup`), and
// org-scoped registration listing and revocation. A new `Agent auth` tag, an
// unauthenticated route (the first in the public spec), and `iwa_` as a third
// bearer credential format. All additive: no existing route or shape changed.
// (Corrected before publication: the first cut of this spec described only the
// agent's half of the ceremony, and typed the revoke response as bare `Ok`
// when the route also returns `revoked`.)
// 1.28.0: the wallboard; one read (`GET /wallboard`) answering "is anything
// wrong right now" for a screen on a wall, plus a `wallboard` member on the
// workspace TabTarget kind enum. All additive.
// 1.29.0: the operations calendar; one dated view over freezes, sleep
// windows, deadlines, commitment terms, scheduled workflow runs and incidents
// (`/calendar`), revocable iCalendar subscriptions (`/calendar/subscriptions`),
// the unauthenticated `GET /api/calendar/{token}.ics` feed those mint, and a
// `calendar` member on the workspace TabTarget kind enum; without which a
// persisted Calendar tab is silently dropped on reload. All additive.
// 1.29.1: the wallboard drops its query-monitors source; it read a table
// whose migration had not shipped, so every wall named it as unreadable and
// sat amber. One fewer tile in `tiles`, which is an unenumerated list, and
// prose corrections either side of it; no route, shape or field changed.
// 1.30.0: the cloud as an SSH agent; POST `/ssh-keys/{id}/sign` produces one
// publickey-auth signature with a server-generated org key whose private half
// never leaves the cloud. What lets the desktop app stream Linux applications
// directly from a host using a cloud key. One new route, two new schemas and
// the SshSignAlgorithm enum. Additive.
// 1.31.0: Linux application host setup; `POST /apps/check` reports what a
// host is missing before applications can run there (gzip, xkb data, a session
// bus, fonts, software GL, an icon theme, and somewhere exec-capable to stage
// the app server), and `POST /apps/setup` installs it with the host's own
// package manager and re-probes. Two new routes, a `Linux applications` tag,
// and the first `application/x-ndjson` response in the document. All additive.
// 1.33.0: runbooks; the org's procedures as ordered steps (`/runbooks` CRUD),
// the runs performed against them with their per-step record of who did what
// (`/runbooks/{id}/runs`, `/runbooks/runs/*`), and a `runbooks` member on the
// workspace TabTarget kind enum, without which a persisted Runbooks tab is
// silently dropped on reload. All additive.
// 1.34.0: on-call rotations; `/on-call/schedules` CRUD, `/on-call/now`,
// shift previews and covers, plus a new `on-call` member on the
// AlertDestination union so a routing rule can name "whoever is on call"
// instead of a fixed channel. All additive.
// 1.35.0: status page custom domains; attach/refresh/detach a vanity
// subdomain via Cloudflare for SaaS, plus additive customHostname* fields on
// StatusPage. All additive.
// 1.36.0: restore drills; the record that somebody actually restored a
// backup, how long it took, and whether they checked what came back
// (`/backups/drills`, `/backups/drills/log`). Additive; the existing backup
// coverage shapes are unchanged.
// 1.37.0: query monitors; a read-only SQL query on a schedule with a
// threshold and an alert (`/query-monitors` CRUD plus `/query-monitors/test`,
// the editor's unsaved preview), and the wallboard's fourth source back, now
// that the table it reads exists. All additive.
// 1.38.0: withdraw the 1.35.0 status-page custom domain surface (the
// `custom-hostname` routes and `customHostname*` fields on StatusPage);
// rolled back pending an edge-routing fix; a reapply PR restores it. Strictly
// a removal, but versioned as a minor because the surface existed briefly and
// unannounced; treat 1.35–1.37 clients of those routes as unsupported.
// 1.39.0: query monitor targets; `/query-monitors/targets` lists what a
// monitor can run against: accounts with their own SQL driver plus the
// SQL-capable resources inside each (ClickHouse services, D1/Turso databases,
// Databricks warehouses, BigQuery datasets), which is what lets a monitor
// watch a database that is a resource rather than the account. Create/update
// now also validate a monitor's resource against the synced rows and fill
// `resourceTypeId` from the resource, so callers may omit it. All additive.
// 1.40.0: Tailscale plugin, cross-provider SSH service enrollment, and
// `supportsSshInstall` on resource detail, and agent service accounts plus
// T3 Code access over Tailscale. Additive.
// 1.41.0: new resource type ids on the `resourceTypeId` enum. Additive.
// 1.42.0: the carbon estimate; `GET /carbon`, estimated operational CO2e per
// resource, region, account and provider, with its assumptions and its
// unestimatable rows on the response. Carbon also rides beside every price:
// a `carbon` member on the `POST /resources/cost-estimate` response,
// `currentMonthlyKgCo2e`/`monthlyKgCo2eSaving` on OversizedResource,
// `monthlyKgCo2e`/`uncarbonedCount` on EnvironmentCostEstimate, and an
// optional `carbon` hint on the create-config response. All additive.
// 1.42.2: the Slack `install-url` now returns this server's
// `/api/slack/oauth/start` hop instead of a slack.com URL, and the state it
// carries expires after 30 minutes and only completes in the requesting
// user's own signed-in browser. Same response shape; open it the same way.
// 1.42.3: security fix. The workflow schedule sub-resource now requires
// `workflows:read` / `workflows:write` instead of the dashboard permissions,
// and PUT also needs `secrets:read` when the workflow has secrets assigned.
// Keys that held the dashboard permissions were granted the workflow ones by
// the earlier permission split, so existing clients keep working. Automated
// runs now act as the workflow's last editor rather than its creator.
// 1.43.0: Grafana Cloud and the October 2026 provider batch plugin IDs and resource type IDs. Additive.
// 1.44.0: cost visibility scopes and per-object sharing. Adds cost-visibility and sharing routes, costVisibility on /team/me, and sharing:override.
// 1.45.0: PDF export and scheduled dashboard delivery routes and schemas. Additive.
// 1.46.0: New Relic plugin and resource type IDs, plus provider-filled credential choices. Additive.
// 1.47.0: Datadog plugin; `datadog` on the `pluginId` enum and its resource type ids on the `resourceTypeId` enum. Additive.
// 1.48.0: the Anyscale plugin. Adds `anyscale` to the pluginId enum and its
// resource types (organization, cloud, project, workspace, job, service,
// compute-config, budget) to the resourceTypeId enum.
// 1.49.0: Baseten plugin; `baseten` on the `pluginId` enum and its resource
// type ids on the `resourceTypeId` enum. Additive.
// 1.50.0: FOCUS 1.3. Cost exports gain `schema` (`native` | `focus-1.3`;
// optional on input, where omitted keeps the stored value, and always present
// on CostExport), and `POST /costs/focus-export` downloads the rows a cost
// query selects as a FOCUS 1.3 CSV. Additive.
// 1.51.0: warehouse destinations for cost exports (Snowflake and Databricks
// tables): a `warehouse` branch on CostExportDestination, plus
// `GET /cost-exports/warehouse-sinks`, `POST /cost-exports/warehouse-options`
// and `POST /cost-exports/warehouse-setup`. Additive.
// 1.52.0: price catalog. `GET /price-catalog/providers`, `/search` and
// `/compare` (resources:read), and `price-catalog` on the TabTarget enum. Additive.
// 1.53.0: managed-account pricing. `tiered` and `expression` billing-rule kinds with
// `tiers`/`tierMode`/`tierScope`/`expression` and `managedAccountIds`; `pricing` on managed
// accounts (re-rating to public pricing, discount treatment); per-line `effects` and
// `effects`/`rerateCoverage`/`warnings`/`expressionFailures` on invoice derivations;
// `POST /billing-rules/preview` and `POST /billing-rules/reorder`. Additive.
// 1.54.0: GitHub issue filing (`/github-issues/*`), the `github-issues` alert routing destination, the `savingsFindings` trigger, the `savings_finding` push payload and the `github-issues:read`/`:write` permissions. Additive.
// 1.55.0: cost canvases (`/cost-canvases` CRUD, draft, preview, run, PDF and
// delivery schedules), a `cost_canvas` dashboard widget kind and sharing
// object type, `cost-canvases` on the TabTarget kind enum (with `canvasId`),
// and the `6m` relative date-range preset. All additive.
// 1.56.0: AI request attribution; /ai-attribution sources, dimensions, locations, stats, spend
// and reattribute routes. Caller dimensions surface as `caller:<key>` tag keys. Additive.
// 1.57.0: budget hierarchies, usage budgets and flexible periods. Budgets gain
// `measure`, `usageUnit`, `usageAmount`, `period` and `parentBudgetId`;
// `amountCents` becomes optional (a usage budget and an explicit period list
// do not use it); `BudgetWithStatus` gains the current period, its limit, the
// usage figures and the rollup fields; alert events gain the period bounds and
// usage figures; `GET /costs/dimensions` accepts `dimension=usage-units`; and
// `GET /budgets/{id}` is documented as the `BudgetWithStatus` it always
// returned. All additive.
// 1.58.0: cost display options. `measure` (cost/usage/count), `usageUnit` and
// `cumulative` on CostQueryRequest and CostGraphConfig; `hourly` and
// `quarterly` binnings; `donut` and `table` chart types; `measure`/`usageUnit`
// on CostQueryResponse; `granularity` on CostAccountStatus;
// `dimension=usage-units`; an optional overrides body on
// POST /cost-reports/{id}/run. Additive.
// 1.59.0: custom cost sources. `/custom-cost-sources` CRUD plus a chunked
// upload sequence (`/{id}/uploads`, `…/rows`, `…/complete`, DELETE an
// upload). Each source reads as its own `custom:<id>` provider in cost
// queries. Additive.
// 1.60.0: business-metric importers (importer-sources/options/preview, /{id}/importer CRUD, run, runs),
// an optional `label` on metric values, `import` as a value source, `importer` on BusinessMetric, and the
// Metronome plugin and resource type IDs. Additive.
// 1.61.0: virtual tags. `/virtual-tags` CRUD plus `/preview` and
// `/{id}/reprocess`; a `virtual_tag` value on every cost dimension enum (keyed
// by `tagKey` / `groupByTagKey` like `tag`), `dimension=virtual-tag-keys` on
// `/costs/dimensions`, `virtualTagKey`/`virtualTagValue` on allocation rule
// matches, and `virtualTagKeys` on cost export queries. All additive.
// 1.62.0: tag key settings. New `GET /tag-keys` (discovered keys with usage)
// and `GET/PUT /tag-keys/settings` (hidden keys and prefix patterns, preferred
// keys). `GET /costs/dimensions?dimension=tag-keys` now applies them: values
// are `{value, label, preferred?}` objects (were bare strings; the union
// already allowed both), preferred first, hidden omitted unless the new
// `includeHidden=true`. `MetricAlertSelectorOptions` gains `preferredTagKeys`.
// 1.63.0: automatic exchange rates from the ECB reference feed. Currency
// settings gain `autoRates` and `rateBasis`, stated rates an optional
// `effectiveTo`, conversion notices name each rate's source and date, and
// `GET /currency/lookup` and `GET /currency/feed` are new. Additive.
// 1.64.0: `POST /cost-reports/bulk` (all-or-nothing move/delete of reports and
// folders), `POST /budgets/{id}/events/{eventId}/note` (a note on a fired budget
// alert), and `note` on BudgetAlertEvent and on BudgetWithStatus's
// currentMonthEvents. Additive.
// 1.65.0: anomaly feedback. Verdict and suppression routes, sensitivity and precision reads, feedback/suppressionId on CostAnomaly, optional feedbackTuning on anomaly settings. Additive.
// 1.66.0: `multiple` on a credential field's `providerOptions` (a multi-pick
// provider-filled choice, first used by the Kubernetes cost label-key
// pickers). Additive.
// 1.67.0: Kubernetes network costs. `GET /network-flows/kubernetes/{accountId}`
// (one cluster's traffic by namespace, workload and boundary, with its billed
// data transfer apportioned) and `GET`/`PUT .../settings` (the per-cluster
// billed source). Kubernetes accounts now take part in network flow
// collection; their rows re-cut node traffic and are left out of the org-wide
// `GET /network-flows` totals unless that account is asked about by
// `accountId`. `recut` on NetworkFlowAccountStatus. Additive.
// 1.68.0: `blended` cost basis (commitment discounts spread evenly over eligible usage) on every costBasis/basis enum, and an optional `blending` capability flag on cost status. Additive.
// 1.69.0: business-metric calculations. Unit-cost modes `usage_unit_cost` and `raw_metric`, `scale`, label filters and `groupByLabel`, `absoluteMargin` on margin points, multi-dimensional `labels` on values (beside the single `label`), `labelMappings`/`thresholds` on metrics, `GET /business-metrics/{id}/labels`, `GET /business-metrics/usage-units`, `POST /business-metrics/usage-unit-costs`, the unit-cost fields on CostGraphConfig, and the `unit_cost_threshold` efficiency-alert kind. `UnitCostQueryResponse.metric` is now nullable (null only for the new usage mode). Additive.
// 1.70.0: `remediation` (ready-to-run commands + Terraform hint) on orphan, oversized,
//         sleep-schedule and idle-commitment findings. Additive.
// 1.71.0: realized savings. `GET /savings/realized`, `/savings/events` CRUD, `GET`/`PUT /savings/settings`, and the `realized_savings` dashboard widget kind. Additive.
// 1.72.0: extended-support findings (`/extended-support` + settings), the `extendedSupportAlerts` alert trigger, `extended_support` issue-filing kind, and `extended-support` (plus the already-emitted `lease`) on the expiry kind enum. Additive.
// 1.73.0: email alerts. `email-member` / `email-address` alert routing
// destinations (plus `members`, `emailAvailable`, `emailSettings` and
// `memberDomains` on the alert-rules response); an optional
// `emailRecipients` on budgets, cost change alerts, the anomaly settings and
// the efficiency alert settings (absent on a write means unchanged); and
// `GET /alert-email`, `GET|PUT /alert-email/settings` and
// `DELETE /alert-email/suppressions/{id}`. All additive.
// 1.74.0: FOCUS 1.4. `focus-1.4` on the CostExportSchema enum, and an
// optional `version` (`1.3` | `1.4`, default `1.3`) on
// `POST /costs/focus-export`, whose response now carries `X-Focus-Version`.
// Additive: an existing export or a request without `version` writes 1.3.
// 1.74.1: creating or moving a report or folder into a folder now needs editor
// on that folder, as the bulk move already did; a viewer gets a 403.
// 1.75.0: `advanced` on CredentialField; a rarely needed optional setting (a
// custom CA bundle) that credential forms collapse under "Advanced options".
// Additive.
// 1.76.0: 76 new plugins, which extend the `pluginId` and `resourceTypeId`
// enums (NATS includes `nats-kv-bucket` and `nats-object-store`). Paging providers: the `paging-provider` and `provider-on-call`
// alert-routing destination kinds, `GET /paging-providers` (plus
// `/destinations`, `/events`, `PUT /{accountId}/settings`,
// `POST /{accountId}/sync`, `GET /{accountId}/on-call/{sourceId}`),
// `GET /paging-incidents` with `POST .../acknowledge` and `.../resolve`, and
// the public `POST /api/paging-webhooks/{token}`. All additive.
// 1.77.0: just-in-time access: `/jit-access` accounts, pickers, policies
// (CRUD) and requests (create, approve, deny, cancel, extend, revoke), the
// `jit-access` member on the workspace TabTarget enum, the
// `jit_access_request` push payload, and `jitGrantIssues` on the access
// review response. All additive.
// 1.78.0: service-level objectives. `/slos` CRUD plus `/slos/sources`,
// `GET /slos/{id}` (with hourly history) and `POST /slos/{id}/freeze`; the
// `sloAlerts` alert trigger; `slos` on the workspace `TabTarget` kind enum
// (with an optional `sloId`); and an `slos` section in the org config
// document. All additive.
// 1.79.0: pull request checks. `GET /pr-checks`, `GET|POST
// /pr-checks/repositories`, `GET|PUT|DELETE /pr-checks/repositories/{id}`,
// `GET /pr-checks/runs` and `POST /pr-checks/preview`. Additive.
// 1.80.0: provider OAuth ("Connect with X"). `POST /provider-oauth/{pluginId}/authorize`,
// an optional `oauth` summary on plugin listings, `oauthStatus` on accounts and
// account detail, sealed `__oauth` grants accepted on account create and
// credential update, and a 409 `oauth_reconnect_required` from
// `GET /accounts/{id}/credentials`. Additive.
// 1.81.0: services and scorecards (`/services`, `/scorecards`, the org grade
// at `/scorecards/org` and `/scorecards/org/history`, the
// `scorecardAlerts` trigger, `affectedServices` on incidents), outbound event
// subscriptions (`/event-subscriptions` plus one OpenAPI `webhooks` entry per
// event type, including `service.changed`, `scorecard.level_changed`,
// `vulnerability.found` and `dora.band_changed`), leaked credentials
// (`/leaked-secrets`, `leakedCredentials` on posture, the
// `leakedSecretAlerts` trigger), vulnerabilities (`/vulnerabilities` with
// owning `services` and `serviceId`/`resourceId` filters, settings,
// dismissals, the `vulnerabilityAlerts` trigger), compliance evidence packs
// (`/compliance`), DORA delivery metrics (`/dora`), SaaS seats (`/seats`),
// the `services`, `vulnerabilities`, `compliance` and `delivery` members of
// the workspace `TabTarget` enum, and the new push payloads. All additive.
// 1.82.0: the cost reporting and FinOps workflow pass, one bump for the stack.
// - Kubernetes efficiency reports (`/k8s-efficiency-reports` CRUD, `query`,
//   `options`, `values`, `{id}/run`, `{id}/export`).
// - Savings findings workflow: `GET /savings/findings`,
//   `POST /savings/findings/status`, `/savings-views` CRUD, the
//   `savings.finding.status_changed` event type, and `savingsViews` in the org
//   config document.
// - Resource reports (`/resource-reports` CRUD, `/options`, `/tag-values`,
//   `/query`, `/csv`, `/folders`, `/{id}/rows`, `/{id}/csv`).
// - Dashboard KPI and text widgets (`kpi` and `text` in `DashboardWidgetKind`,
//   `POST /dashboards/kpi`), `POST /dashboards/widgets/{widgetId}/duplicate`,
//   and widget spans validated as 1-12 on `PATCH /dashboards/widgets/{widgetId}`
//   (a `gridW`/`gridH` of 0 or over 12 was accepted and never drawn).
// - `CostFilterOperator` gains `flexible_match`, `contains`, `not_contains`,
//   `starts_with`, `is_set` and `is_not_set` on every cost filter; virtual tag
//   rules may filter on other virtual tags.
// - Cost chart axes: `xAxis`, `xAxisTagKey` and `segmentByDate` on cost queries,
//   saved graph configs and report run overrides, `comparisonStyle` on saved
//   configs, and the `xAxis` block on `CostQueryResponse`.
// - `contributors` on `CostAnomaly` and the driver fields plus `contributors`
//   on the `cost.anomaly.detected` event payload.
// - Forecast bounds (`low`/`high` on forecast points, `forecastConfidenceLevel`,
//   `forecastLowCents`/`forecastHighCents` on budgets), named forecasts
//   (`/cost-reports/{id}/forecasts` CRUD, `POST /cost-reports/{id}/forecasted-costs`),
//   `/business-metrics/{id}/forecast-values`, and the `cost_forecast` scenario
//   referent kind.
// - Idle findings (`/idle-findings` overview, settings and re-scan) and the
//   optional `idle` and `estimate` members of `OrphanedResource`.
// - Saved network flow reports (`/network-flows/report-options`,
//   `/network-flows/report-query`, `/network-flows/reports` CRUD and `{id}/run`).
// - Billing profiles (`/billing-profiles` CRUD, `billingProfileId` on managed
//   accounts, `billing` on invoices, the `tax` invoice line kind),
//   `GET /invoices/{id}/pdf`, `GET /managed-accounts/unassigned` and
//   `POST /managed-accounts/assignments[/preview]`.
// - Exchange-rate CSV upload (`POST /currency/rates/import`,
//   `GET /currency/rates/template`), unit-cost exports, async cost export jobs
//   (`/costs/exports/jobs`), and per-report anomaly alerts
//   (`/cost-reports/{id}/anomaly-alert`, `GET /cost-report-anomaly-alerts`).
// - Default dashboards: `GET /dashboards/default`, `PUT|DELETE
//   /dashboards/default/me`, `GET /dashboards/role-defaults`,
//   `PUT|DELETE /dashboards/role-defaults/{roleId}`, `isResolvedDefault`,
//   `resolution` on `/dashboards/default/full`, and `defaultForRoles` in config
//   as code.
// - The command palette: an opt-in `kinds` parameter and an optional `kind` on
//   every hit of `GET /search`, and per-member stars at `GET /starred` and
//   `PUT|DELETE /starred/{kind}/{objectId}`.
// - Live issue status: status fields on the Jira, Linear and GitHub issue
//   links, `acknowledgeOnDone` and `webhook` settings, `/jira/webhook`,
//   `/linear/webhook[/url]`, `/{jira,linear,github-issues}/links/refresh`, the
//   public `/api/issue-webhooks/*` receivers, `budget_alert` on the source-kind
//   enums, and the `issue.status_changed` event type.
// - New `ShareableObjectType` members `kubernetes_efficiency_report`,
//   `savings_view`, `resource_report` and `network_flow_report`, and new
//   workspace `TabTarget` members `k8s-efficiency` and `resource-reports`.
// All additive apart from the widget span bound.
// 1.83.0: agent links. The device flow at `/api/agent-links/requests`
// (`/token`, `/lookup`, `/approve`, `/deny`), the link-authenticated
// `/api/agent-link` tree (`/agents`, `/agents/{id}`, `/agents/{id}/rotate`)
// under a new `agentLinkCredential` security scheme, `GET|DELETE
// /agent-links[/{id}]` and `PATCH /agent-registrations/{id}` on the org tree,
// and `platform` plus `linkId`/`externalId`/`scopes`/`providers` on
// AgentRegistration. All additive.
// 1.84.0: Nibblets agent sessions. `nibblets` on the agent Surface enum,
// `agentLinkId` on AgentSession, `nibbletsLink` on CreateAgentSession, and
// `GET /agents/link-scopes`; and `narrowableScopes` on AgentLinkInfo (an
// agent given `providers` may now hold only resource, secret and storage
// scopes). All additive apart from that last refusal.
// 1.85.0: `GET /api/v1/whoami`, which identifies any bearer credential (API
// key, agent credential or WorkOS token) without an org in the path or a
// scope. Additive.
// 1.86.0: `GET /api/v1/aws-pricing/schema` and `POST /api/v1/aws-pricing/query`,
// read-only SQL over the AWS pricing warehouse behind instances.infrawrench.com,
// for any bearer credential with no scope. Additive.
// 1.87.0: the AWS pricing warehouse gains a `service_events` table (AWS's
// public status page history since 2008), listed by
// `GET /api/v1/aws-pricing/schema` and queryable through
// `POST /api/v1/aws-pricing/query`. Additive.
// 1.88.0: the pricing warehouse covers RunPod (GPU types and CPU pods) and
// Alibaba Cloud ECS beside AWS, and its SQL API moves to the cloud-neutral
// `GET /api/v1/instance-pricing/schema` and `POST /api/v1/instance-pricing/query`.
// The `/api/v1/aws-pricing/*` paths stay as deprecated aliases that behave
// identically, so existing clients keep working. Additive.
// 1.89.0: the pricing warehouse also covers Azure virtual machines (`azure`)
// and Google Cloud Compute Engine (`gcp`), with their pay-as-you-go, spot,
// reservation, savings plan and committed use prices; the instance pricing
// descriptions say so. Additive.
// 1.90.0: `t3Policy` on AgentSettings and AgentSession (the organization's T3
// Code managed policy, the new `T3CodePolicy` schema). Saving settings without
// it keeps the stored policy. Creating a T3 Code session is refused when the
// policy does not allow its tool or turns off its T3 Connect access.
// `POST /agents/t3-policy/apply` rolls the policy out to existing servers, now
// or at their next restart, and `t3PolicyRestartPending` on AgentSession says
// which servers still owe a restart. Additive.
// 1.91.0: optional `measurement` on `POST /billing/checkout` and
// `POST /billing/capacity/checkout`, plus `POST /billing/measurement-consent`
// to update consent on an unpaid checkout. Additive.
// 1.92.0: `POST /api/v1/instance-pricing/query`, and only that path, also accepts
// the key the web and desktop apps ship with. Additive.
// 1.93.0: the pricing warehouse also covers Hetzner cloud servers and Server Auction
// listings (`hetzner`, `hetznerauction`), OVHcloud Public Cloud and eco servers (`ovh`,
// `ovheco`), Oracle Cloud compute (`oracle`) and IBM Cloud VPC (`ibm`); the instance
// pricing descriptions say so. Additive.
// 1.94.0: resource type summaries, child type refs and dashboard pin details gain an
// optional `iconKey`, the word a plugin declares for what a type is. Additive.
// 1.95.0: plugin summaries gain optional `sshTunnel`, `jumpHost` and `kvBrowser`, which
// plugins now declare instead of hosts hard-coding them. Additive.
// 1.96.0: `POST /accounts/{id}/sync` answers with optional `incompleteLists`, the types
// a sync refused to prune because their list could not be read whole. Additive.
// 1.97.0: `LeakedSecretScanner` gains `lastPartial`, set when the last scan read only part
// of the scanner's findings. Additive.
// 1.99.0: the API is served by Effect HttpApi and this document is generated from its
// endpoint definitions (`@infrawrench/api-contract`) instead of hand-written Zod paths.
// Additive: chat (list, create, get, update, archive, spend, decide-pending), workflows
// (list, create, get, update, delete, check, run, runs, metrics), the GitHub reads and
// `resources/tunnel-ssh-attach` are documented for the first time; the SSH fan-out run
// documents its `x-change-freeze-override` header; `NetworkFlowSettings` PUT takes
// `initialLookbackDays` optionally (the server always kept the stored value); service
// summaries reuse `PostureFinding`; `AccountDetail.pluralDisplayName` is required (it was
// always sent). About 200 corrections where the hand-written document disagreed with what
// the server accepted or sent (nullability, `required`, enums, `additionalProperties`,
// formats), none changing the wire. Error bodies that changed: a permission refusal and a
// Hono `HTTPException` are JSON `{ error }` instead of plain text, a schema refusal is
// `{ error, issues }`, a trailing slash routes like the path without one, and an unknown
// `/api/...` path on a Node pod answers 404 rather than the SPA shell, as the edge did.
// 1.100.0: CI (`/api/org/:orgId/ci`: GitHub accounts, runs, fork approvals,
// usage), the organization's rolled-out features (`/api/org/:orgId/features`),
// a platform admin's per-org feature switch, `ci` in the tab kinds with its
// `runId`, `ci` and `settings/pr-checks` as GitHub install return pages, and
// the `ci:read`, `ci:write` and `ci:approve` permissions.
// 1.101.0: a CI job says what it waited for (`needs` on `CiJobSummary`), and
// a running run's live log (`GET /ci/runs/{runId}/logs`, Server-Sent Events,
// not in the document, like the chat turn stream). Additive.
// 1.102.0: the app is presented as products ("apps"). `home` in the tab kinds,
// with the `productId` a product page's tab is on; the organization's product
// policy (`GET|PUT /api/org/:orgId/products`, the apps turned off, written
// with the new `org:apps:write` permission); accounts
// carry `products`, the apps a connection is for (create, update, list,
// detail); `product` on a plugin's preflight capability; and
// `POST /accounts/{id}/sync` and `sync-type` answer 400 for a costs-only
// account. Additive.
// 1.103.0: CI retries and caches. `POST /api/org/:orgId/ci/runs/:runId/retry`
// (`ci:approve`, optional `noTaskCache`) queues a finished run again and
// answers the new run; `CiRun` gains optional `retryOfRunId`,
// `retriedAsRunId` and `noTaskCache`. `GET /api/org/:orgId/ci/caches`
// (`ci:read`) lists each account's caches per repository, and
// `DELETE /api/org/:orgId/ci/caches/:installationId/:repo` (`ci:write`)
// clears one repository's. Additive.
// 1.104.0: CI downloads. A finished job's output lists the files it kept
// with `downloads:` (`downloads` on `CiJobOutput`), and
// `GET /ci/runs/{runId}/download?job=&path=` answers a short-lived link the
// CI proxy serves one of them from. Clearing a repository's caches leaves its
// downloads, which keep their own retention. Additive.
// 1.105.0: CI concurrency groups and cancelling. `POST
// /api/org/:orgId/ci/runs/:runId/cancel` (`ci:approve`) cancels a queued,
// waiting or running run and answers it; `CiRunStatus` gains `pending`
// (waiting for its `concurrency:` group) and `cancelled`, a job's status
// gains `cancelled`, and `CiRun` gains optional `concurrencyGroups` and
// `cancelRequested`. A cancelled run can be retried. Additive (new enum
// values, which clients decode leniently).
// 1.106.0: boat plugin. `pluginId` gains `boat` and `resourceTypeId` gains
// its `sandbox`, `saved-snapshot`, `environment`, `webhook` and `api-key`
// types. Additive.
// 1.107.0: CI access. `GET /api/org/:orgId/ci/access` (`ci:read`) lists
// the connections that can run CI jobs or lend credentials with what each
// is allowed, resource grants and lent SSH keys; `PUT
// /ci/access/connections/:accountId` and `POST .../preflight`, `GET
// /ci/access/resource-outputs`, `POST|PUT|DELETE /ci/access/grants[/:id]`
// and `DELETE /ci/access/ssh-keys/:id` (`ci:write`) change them, and `PUT
// /ci/access/ssh-keys/:id` (`ci:read`, the key's owner) lends one's own key.
// `CiJobSummary` gains optional `access` and `cloud`, and `CiRunDetail`
// optional `cloudJobs`. Additive.
// 1.108.0: CI schedules. Pipelines' `on.schedule` crons fire for repositories
// connected through the GitHub App: `CiRun.event` gains `schedule`, `CiRun`
// gains optional `pipelineFile`, and `GET /api/org/:orgId/ci/schedules`
// (`ci:read`) lists each repository's scheduled pipelines with their next
// run. Additive (a new enum value, which clients decode leniently).
// 1.109.0: CI manual runs. `POST /api/org/:orgId/ci/runs` (`ci:approve`)
// starts a pipeline with `on.manual` on a branch of the repository, with
// typed inputs, and answers the queued run; `GET /api/org/:orgId/ci/manual`
// (`ci:read`) lists each repository's manual pipelines and their inputs.
// `CiRun.event` gains `manual` and `CiRun` gains optional `inputs`.
// Additive (a new enum value, which clients decode leniently).
// 1.110.0: Fireworks' `reinforcement-fine-tuning-job`, `evaluator` and
// `evaluation-job` leave the `resourceTypeId` enum: Fireworks removed managed
// RFT, evaluators and evaluation jobs. Stored rows of those types are kept.
// 1.111.0: CI uses resources as their peer. `CiResourceGrantInput` and
// `CiResourceGrant` gain optional `peer`: the plugin a resource is used as
// through its type's peer integration (a managed cluster as `kubernetes`),
// with two separate switches, `lend` (`connections: [<ciName>]`) and
// `jobKinds` (`cloud:` jobs), plus limits and `jobRegions`. An update of a
// grant that has a peer must send it (409 otherwise). `CiResourceOutputs`
// gains optional `peers`, each with what it `lends`, its `reach` and
// `lifetime`, and why it is `unavailable`. Saving a grant that turns a job
// kind or region on checks it through the peer and answers 409 when the
// check fails. Additive.
// 1.112.0: `CiRunStatus` gains `skipped`: a push or pull request no pipeline
// runs on (`on:` or `paths:` left every one out) is recorded as `skipped`
// rather than `passed`, without reaching the runners, and
// `GET /api/org/:orgId/ci/runs` leaves these out unless `status=skipped`
// asks for them. Additive (a new enum value, which clients decode leniently).
// 1.113.0: the Infrafile Deploy feature is removed. Every `/deployments`
// route goes (repos, envs, plan, runs, a run's cost impact, rollback and the
// four trigger routes), with their schemas; `deployments` leaves the TabTarget
// kind enum and the moment feed enum; `deployment` leaves the moment and
// incident timeline link kinds; `infrafile` leaves the DORA event source enum;
// `POST /cost-annotations/change-impact` accepts only the `change` subject
// kind; and `deployments:plan` leaves the permission catalog. By the rule
// above that is a major, and it is released as a minor deliberately, by the
// owner's decision: the feature had no production use beyond test runs, and a
// major would also move the Go SDK's module path. DORA keeps
// `deployments:read` and `deployments:write`, and its `POST /dora/deployments`.
// 1.114.0: pull request checks no longer single out a file named `Infrafile`:
// `infrafile` leaves the `PrCheckReport` file kind enum, and such a file is
// now skipped like any other file the check does not read. Narrowing a
// response enum is a major by the rule above; it ships as a minor for the
// same reason as 1.113.0, and reports stored before it lose those entries
// when read, so a client never sees the old value.
// 1.114.1: `GET /api/org/:orgId/audit-logs` and `GET /api/org/:orgId/changes`
// answer `total` as the integer the spec always said, not a numeric string,
// and the audit log keeps `page` and `pageSize` within their documented
// ranges (`pageSize` above 200 reads as 200). Fixes; the audit log's paging
// parameters gain descriptions.
// 1.115.0: CI is on for every organization, so its per-organization rollout
// goes: `GET /api/org/:orgId/features` and the platform admin's
// `PUT /api/admin/organizations/:orgId/features/:feature` are removed with
// `OrgFeatureName`, `OrgFeatureList`, `AdminFeatureUpdate` and
// `AdminFeatureResult`, and `AdminOrganization` loses `features`. CI routes
// no longer answer 404 for an organization nobody turned CI on for, and
// `CiStatus.enabled` is always true (kept for clients that hide CI when it is
// false). Removals ship as a minor by the owner's decision, as in 1.113.0.
// 1.116.0: chat runs on Claude only. The `model` enum of
// `ChatConversationCreateInput` and `ChatConversationModelInput` is now
// `claude-sonnet-5-5` (the default when `model` is omitted) and
// `claude-opus-5-5`; `gemini-3.7-flash`, `claude-sonnet-5`, `claude-opus-5`
// and `claude-haiku-4-5` are gone, and every stored conversation was moved to
// `claude-sonnet-5-5`. Removals ship as a minor by the owner's decision, as in
// 1.113.0.
// 1.117.0: saved commitment reports under `/api/org/:orgId/commitments`:
// `GET /report-options`, `POST /report-query`, `GET`/`POST /reports`,
// `GET`/`PUT`/`DELETE /reports/:id` and `POST /reports/:id/run`, with their
// `CommitmentReport*` schemas; `commitment_report` joins the
// `ShareableObjectType` enum. Additive.
// 1.118.0: the account root's resource detail also lists the plugin's other
// top-level types and their resources in `childTypes` and `childResources`,
// marked by the new optional `ChildTypeRef.topLevel`, so the account page
// keeps every type and its Create button. Additive.
// 1.119.0: `GET /api/org/:orgId/associations/candidates` lists the resources
// whose outputs can fill a secret field (the Reroll dialog's "From resource"
// list), with the `AssociationCandidate` schema. `POST /associations/literal`
// now applies the value upstream first when the resource's plugin can, and
// answers 502 when the provider refuses it. Additive.
// 1.120.0: `POST /associations` reads the provider's plugin, type and account
// from its stored row; `providerPluginId`, `providerResourceTypeId` and
// `providerAccountId` in `AssociationRequest` are now optional, deprecated and
// ignored. Relaxes a request; existing clients are unaffected.
// 1.121.0: heartbeat monitors. `/api/org/:orgId/heartbeats` (list,
// suggestions, create, update, rotate-token, delete, pings) with the
// `Heartbeat*` schemas, and the unauthenticated ping URL `GET|POST
// /api/ping/:token[/start|/fail]`; `heartbeats` joins the `TabTarget` enum,
// `heartbeatAlerts` the alert trigger enum, and `ResourceDetail` gains an
// optional `hasSchedule`. Additive.
// 1.122.0: live updates. `POST /api/org/:orgId/live/tickets` with the
// `LiveTicketRequest`, `LiveTicket` and `LiveSealedQuery` schemas: a poll
// ticket, or a sealed Neon Realtime change-signal query for one topic.
// Additive.
// 1.123.0: migration estimates under `/api/org/:orgId/migration-estimates`:
// `GET /targets`, `POST /preview`, `GET`/`POST /`, `GET`/`PUT`/`DELETE /:id`,
// `GET /:id/result`, `GET /:id/terraform` and `POST /:id/scenario`, with their
// `Migration*` schemas; `migration-estimates` joins the workspace `TabTarget`
// enum. Additive.
// 1.124.0: environment files under `/api/org/:orgId/env-files`: `POST
// /describe`, `POST /resolve`, `GET /sources`, `GET /repos`, `GET /repo-file`
// and `POST /commit`, with their `Infraenv*` schemas (describe and resolve
// take optional `vars`; a resource description names a by-name reference's
// `match` and `matches`); `env-files` joins the workspace `TabTarget` enum.
// Additive.
// 1.125.0: capacity runway under `/api/org/:orgId/quotas`: `GET /runway` and
// `GET /runway/resource?resourceId=` with their `Runway*` schemas, and
// `runwayDays` and `allowanceThreshold` on `QuotaAlertSettings` and its
// update body; `filestore-instance` joins the `resourceTypeId` enum (the GCP
// type was implemented but never registered). Additive.
// 1.126.0: offboarding sweeps under `/api/org/:orgId/offboardings`: list,
// start, preview, members, get, edit, rescan, export, confirm or mark a row,
// and act on a row, with their `Offboarding*` schemas; `offboarding` joins the
// TabTarget kind enum. Additive.
// 1.127.0: a CI run says where its repository lives. `CiRun` gains `source`
// (`github` or `git`, for git.infrawrench.com) and `sourceUrl`, the commit or
// pull request on that forge; `githubUrl` stays and carries the same link.
// Schedules, manual pipelines and `startRun` name a git.infrawrench.com
// repository with `installationId` 0. Additive.
// 1.128.0: the `git:read`, `git:write` and `git:admin` permissions join the
// `Permission` enum, for the organization's namespace on git.infrawrench.com
// (the forge's own API is not part of this document). Additive.
// 1.129.0: the organization's side of git.infrawrench.com under
// `/api/org/:orgId/git`: `GET /` (namespace, plan limits and usage), `PUT
// /namespace` (claim or rename, `git:admin`), `PUT /settings` (the default
// visibility of new repositories) and `GET /repositories`, with their
// `GitForge*` schemas. Additive.
// 1.130.0: `GET /org/{orgId}/iac/resource` answers `managedBy`, the Terraform
// workspaces on git.infrawrench.com whose current state holds the resource
// (repository, root path, workspace, address and a link). Additive.
// 1.130.1: `managedBy` on `GET /org/{orgId}/iac/resource` lists a workspace of a
// private repository only for a caller with `git:read` (or more) in the
// organization. No shape changes.
// 1.131.0: Git is behind a per-organization flag a platform admin turns on
// (temporary). `GET /org/{orgId}/team/me` answers
// `gitEnabled`, and the `/api/org/:orgId/git` routes answer 404 while it is
// false. Additive.
// 1.132.0: `GET /org/{orgId}/git` answers `reservedNamesAllowed`, true for a
// platform admin, who may claim a reserved namespace name. Additive.
// 1.133.0: `POST /org/{orgId}/agents/sessions` takes `gitWork` (`AgentGitWork`:
// `owner`, `repo`, `pull`), a pull request on git.infrawrench.com for a
// terminal session to work on, with `git:write`. Additive.
// 1.134.0: git.infrawrench.com has branch pages, not pull requests.
// `AgentGitWork` names the page by its key, `branch` (`work/fix-login`, or
// `work/fix-login~2` for an earlier page of a name used again), in place of
// `pull`, and `GitForgeRepository.openPullRequests` is `openBranches`. A
// minor bump by decision: both shipped days ago behind a per-organization
// flag, and the only client of `gitWork` is the forge's own start link.
// 1.135.0: Git is on for every organization (the per-organization flag is
// gone, Git is in beta). The `/api/org/:orgId/git` routes no longer answer 404
// for an organization without the flag, so `GET /org/{orgId}/git`, `GET
// /org/{orgId}/git/repositories` and `PUT /org/{orgId}/git/namespace` drop
// their 404 response. `gitEnabled` on `GET /org/{orgId}/team/me` is deprecated
// and always true; it stays until the next major version. The platform-admin
// `PUT /admin/organizations/{orgId}/git` and `AdminOrganization.git` are
// removed. A minor bump by decision: the admin route was the flag's own
// switch, usable only by platform admins from the app's `/admin` page.
// 1.136.0: Infrawrench CI's plan gate answers on the API. On the free plan,
// `PUT /org/{orgId}/ci/accounts/{installationId}` with `enabled: true`, `POST
// /org/{orgId}/ci/runs`, `POST /org/{orgId}/ci/runs/{runId}/retry`, `POST
// /org/{orgId}/ci/runs/{runId}/approve` and `PUT
// /org/{orgId}/ci/values/{kind}/{name}` answer 402 with the plan's sentence
// (they used to record what would never run). Turning an account off,
// cancelling, rejecting and deleting a value are unchanged. Additive: a new
// declared error on five endpoints.
// 1.137.0: Infrawrench for Open Source. `GET /org/{orgId}/billing/open-source`
// (`OpenSourceStatus`: the bars, the organization's plan and the GitHub
// organizations it can verify through) and `POST
// /org/{orgId}/billing/open-source/verify` (`OpenSourceVerifyRequest` ->
// `OpenSourceVerification`), which grants a complimentary plan to a GitHub
// organization with a qualifying repository. `BillingStatus` answers
// `openSource`, and `GET /org/{orgId}/github/install-url` takes
// `return=settings/billing`. Additive.
// 1.138.0: Quantum readiness. The `crypto` domain under `/org/{orgId}/crypto`:
// `GET /summary`, `GET /assets`, `POST /dismissals` and `DELETE
// /dismissals/{assetKey}`, the endpoint list (`GET`, `POST`, `PUT`, `DELETE
// /endpoints`, `POST /endpoints/{endpointId}/probe`), `GET` and `PUT
// /settings`, `GET /cbom` (a CycloneDX 1.7 CBOM) and `GET /forge`; and its
// `cryptoCode` group under `/crypto/code` for GitHub repositories
// (repositories, scan now, assets, dismissals, settings). `PrCheckReport`
// answers an optional `crypto` section. Seventeen new `resourceTypeId`
// values (AWS KMS keys, EC2 key pairs, IAM server certificates, Transfer
// servers, API Gateway domains; GCP SSL policies, Certificate Manager
// certificates, CA pools and certificate authorities; Azure Key Vault keys
// and Front Door profiles, endpoints and domains; Vault transit keys;
// Kubernetes cert-manager certificates; GitHub deploy keys and member SSH
// keys), and the `crypto` workspace tab kind in `TabTarget`. Additive.
// 1.139.0: Revoking an API key by holding it. `POST /api-keys/revoke`
// (`RevokeApiKeyByPossessionRequest` -> `RevokeApiKeyByPossessionResult`)
// takes no credentials: the `iwk_` key in the body is the authorization, and
// the key is revoked whichever organization owns it. Additive.
// 1.140.0: Infrawrench Hosting. `/api/org/:orgId/hosting/...`: locations,
// placements, usage, projects (with `app.yml` export and apply), services,
// environments (location resolution, routes, variables, domains, deploy,
// canary, revoking pins), databases, releases (apply, cancel, rollback,
// promote), logs, metrics and route costs, gated by the new `hosting:read`,
// `hosting:write` and `hosting:deploy` permissions. The live topic `hosting`;
// the workspace tab kinds `hosting` and `project` (`TabTarget.projectId`,
// `TabTarget.environmentId`). Additive.
export const API_VERSION = "1.140.0";
