package iw

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

// This test is the substitute for code generation.
//
// The provider's wire structs are hand-written, because two of the objects it
// manages (scenario models and billing rules) are not in the checked-in
// OpenAPI document at all, and the repository's SDK generator degrades exactly
// the schemas this provider needs most (tagged unions become `any`, and
// `readOnly` and `default` are dropped, which are precisely the signals that
// decide whether a Terraform attribute is Computed). Generating would have
// produced types that could not express what the provider has to express.
//
// Hand-writing then has one failure mode: the structs drift from the API and
// nobody notices. This test closes that hole from the other side. For every
// schema the spec *does* carry, it asserts that every property in the spec is
// either decoded by the corresponding Go struct or named in an explicit ignore
// list with a reason. A field added to the API therefore fails the build until
// somebody has looked at it and decided.
//
// The check deliberately runs in one direction only. Extra fields on the Go
// side are expected and fine: the checked-in openapi.json lags the routes, so
// the provider knows about fields the document has not caught up with yet.

const specRelativePath = "../../../app/packages/web/openapi.json"

type specCheck struct {
	// schema is the name under components.schemas.
	schema string
	// value is a zero instance of the Go struct that decodes it.
	value any
	// ignored lists spec properties the provider deliberately does not decode.
	// Every entry needs a reason in the comment above it.
	ignored []string
}

func specChecks() []specCheck {
	return []specCheck{
		{schema: "CostFilter", value: CostFilter{}},

		{schema: "BudgetInput", value: BudgetInput{}},
		{
			schema: "BudgetFull",
			value:  Budget{},
			// Soft-delete bookkeeping. A row Terraform can see is by
			// definition not deleted, so the field carries no information.
			ignored: []string{"deletedAt"},
		},
		{
			schema: "BudgetWithStatus",
			value:  Budget{},
			// This period's firing history, and where a parent's children
			// currently outgrow it. Operational state, not configuration:
			// both change under a plan that changes nothing.
			ignored: []string{"currentMonthEvents", "hierarchyWarnings"},
		},

		{schema: "CostCentre", value: CostCentre{}},
		{schema: "CostCentreInput", value: CostCentreInput{}},

		{
			schema: "CustomCostSource",
			value:  CustomCostSource{},
		},
		{schema: "CustomCostSourceInput", value: CustomCostSourceInput{}},

		{schema: "AllocationRule", value: AllocationRule{}},
		{schema: "AllocationRuleInput", value: AllocationRuleInput{}},
		{schema: "AllocationRuleMatch", value: AllocationRuleMatch{}},

		{schema: "TagPolicy", value: TagPolicy{}},
		{schema: "TagKeySettings", value: TagKeySettings{}},
		{schema: "RequiredTag", value: RequiredTag{}},

		{schema: "SavedCostFilter", value: SavedCostFilter{}},
		{schema: "SavedCostFilterInput", value: SavedCostFilterInput{}},

		{schema: "SavingsView", value: SavingsView{}},
		{schema: "SavingsViewInput", value: SavingsViewInput{}},
		{schema: "SavingsFindingFilter", value: SavingsFindingFilter{}},
		{schema: "SavingsFindingSort", value: SavingsFindingSort{}},

		{schema: "CostReport", value: CostReport{}},
		{schema: "CostReportInput", value: CostReportInput{}},
		{schema: "CostGraphConfig", value: CostGraphConfig{}},
		{schema: "ResourceReport", value: ResourceReport{}},
		{schema: "ResourceReportInput", value: ResourceReportInput{}},
		{schema: "ResourceReportConfig", value: ResourceReportConfig{}},
		{schema: "ResourceReportFilters", value: ResourceReportFilters{}},
		{schema: "ResourceReportTagFilter", value: ResourceReportTagFilter{}},
		{schema: "ResourceReportSort", value: ResourceReportSort{}},
		{schema: "CostReportFolder", value: CostReportFolder{}},
		{schema: "KubernetesEfficiencyReport", value: KubernetesEfficiencyReport{}},
		{schema: "KubernetesEfficiencyReportInput", value: KubernetesEfficiencyReportInput{}},
		{schema: "KubernetesEfficiencyConfig", value: KubernetesEfficiencyConfig{}},
		{schema: "KubernetesEfficiencyFilter", value: CostFilter{}},
		{schema: "CostReportFolderInput", value: CostReportFolderInput{}},

		{schema: "CostAlert", value: CostAlert{}},
		{schema: "CostAlertInput", value: CostAlertInput{}},

		{schema: "CostExport", value: CostExport{}},
		{schema: "CostExportInput", value: CostExportInput{}},
		{schema: "CostExportQuery", value: CostExportQuery{}},

		// Scenario models and billing rules were absent from the checked-in spec
		// until the 1.9.0 regeneration; they are covered here now, which is what
		// TestKnownAbsentSchemasAreStillAbsent existed to prompt.
		{schema: "CostScenarioModel", value: CostScenarioModel{}},
		{schema: "CostScenarioModelInput", value: CostScenarioModelInput{}},
		{schema: "CostScenarioAdjustment", value: CostScenarioAdjustment{}},
		{schema: "CostScenarioScopeTerm", value: CostFilter{}},

		{schema: "BillingRule", value: BillingRule{}},
		{schema: "BillingRuleInput", value: BillingRuleInput{}},
		{schema: "BillingRuleMatch", value: BillingRuleMatch{}},
		{schema: "BillingRuleAdjustment", value: BillingRuleAdjustment{}},
		{schema: "BillingRuleTier", value: BillingRuleTier{}},

		// VirtualTag's `status` is an inline object rather than a named schema,
		// so the deliberately undecoded `status.stats` never reaches this check.
		{schema: "VirtualTag", value: VirtualTag{}},
		{schema: "VirtualTagInput", value: VirtualTagInput{}},
		{schema: "VirtualTagRule", value: VirtualTagRule{}},
		{schema: "VirtualTagSource", value: VirtualTagSource{}},
		{schema: "VirtualTagAllocation", value: VirtualTagAllocation{}},

		{schema: "BusinessMetricInput", value: BusinessMetricInput{}},
		{schema: "BusinessMetricScopeTerm", value: CostFilter{}},
		{schema: "BusinessMetricCoverage", value: BusinessMetricCoverage{}},
		{
			schema: "BusinessMetric",
			value:  BusinessMetric{},
			// A read-only summary of the importer feeding the metric, which
			// infrawrench_business_metric_importer manages as its own object.
			ignored: []string{"importer"},
		},
		{schema: "BusinessMetricImporterInput", value: BusinessMetricImporterInput{}},
		{schema: "BusinessMetricImporter", value: BusinessMetricImporter{}},
		{schema: "BusinessMetricLabelMapping", value: BusinessMetricLabelMapping{}},
		{schema: "UnitCostThreshold", value: UnitCostThreshold{}},

		{schema: "CostAnnotation", value: CostAnnotation{}},
		{schema: "CostAnnotationInput", value: CostAnnotationInput{}},

		{schema: "CostForecast", value: CostForecast{}},
		{schema: "CostForecastInput", value: CostForecastInput{}},

		{schema: "ReportNotification", value: ReportNotification{}},
		{schema: "ReportNotificationInput", value: ReportNotificationInput{}},
		{schema: "DashboardNotification", value: DashboardNotification{}},
		{schema: "DashboardNotificationInput", value: DashboardNotificationInput{}},
		{schema: "CostReportAnomalyAlert", value: CostReportAnomalyAlert{}},
		{schema: "CostReportAnomalyAlertInput", value: CostReportAnomalyAlertInput{}},
		{schema: "CostReportAnomaly", value: CostReportAnomalyFinding{}},

		// CostCanvasSpec and its block union are not checked: the provider
		// carries the spec as raw JSON end to end, so there is no Go struct
		// that could drop one of their properties.
		{schema: "CostCanvas", value: CostCanvas{}},
		{schema: "CostCanvasInput", value: CostCanvasInput{}},
		{schema: "CostCanvasPlacement", value: CostCanvasPlacement{}},
		{schema: "CostCanvasNotification", value: CostCanvasNotification{}},

		{schema: "CostAnomalySettings", value: CostAnomalySettings{}},
		{schema: "CostAnomalySuppression", value: CostAnomalySuppression{}},
		{schema: "CostAnomalySuppressionInput", value: CostAnomalySuppressionInput{}},
		{schema: "CostEfficiencySettings", value: CostEfficiencySettings{}},
		{schema: "RealizedSavingsSettings", value: RealizedSavingsSettings{}},
		{schema: "SeatSettings", value: SeatSettings{}},

		{schema: "CurrencyConfig", value: CurrencyConfig{}},
		{schema: "CurrencySettings", value: CurrencySettings{}},
		{schema: "CurrencySettingsInput", value: CurrencySettings{}},
		{schema: "FxFeedStatus", value: FxFeedStatus{}},
		{schema: "ExchangeRate", value: ExchangeRate{}},
		{schema: "ExchangeRateInput", value: ExchangeRateInput{}},

		{schema: "SyntheticProbe", value: SyntheticProbe{}},
		{schema: "SyntheticProbeCreate", value: SyntheticProbeCreate{}},
		{schema: "SyntheticProbeUpdate", value: SyntheticProbeUpdate{}},

		{schema: "Heartbeat", value: Heartbeat{}},
		{schema: "HeartbeatCreate", value: HeartbeatCreate{}},
		{schema: "HeartbeatUpdate", value: HeartbeatUpdate{}},

		{schema: "Slo", value: Slo{}},
		{schema: "SloCreate", value: SloInput{}},
		{schema: "SloUpdate", value: SloInput{}},
		{schema: "SloDetail", value: SloDetail{}, ignored: []string{
			// Hourly good/total history and the freeze in effect: display data
			// for the detail page, nothing the resource manages or diffs.
			"buckets", "activeFreeze",
		}},

		{
			schema: "Service",
			value:  Service{},
			// Each scorecard's current score and level on the service: the
			// hourly evaluation's output, which changes without the service
			// changing. Read per scorecard from the app, not from Terraform.
			ignored: []string{"scores"},
		},
		{schema: "ServiceCreate", value: ServiceInput{}},
		{schema: "ServiceUpdate", value: ServiceInput{}},
		{schema: "ServiceLink", value: ServiceLink{}},
		{schema: "ServiceMembershipRule", value: ServiceMembershipRule{}},
		{schema: "ServiceDetail", value: ServiceDetail{}, ignored: []string{
			// The resolved membership: rule matches against the current
			// inventory plus hand-picked members, and the exclusions. It moves
			// with every sync, and explicit membership is managed in the app,
			// so neither the resource nor the data source keeps it; the data
			// source reads Service.memberCount instead.
			"members", "excluded",
		}},

		{schema: "Scorecard", value: Scorecard{}},
		{schema: "ScorecardCreate", value: ScorecardInput{}},
		{schema: "ScorecardUpdate", value: ScorecardInput{}},
		{schema: "ScorecardCheck", value: ScorecardCheck{}},
		{schema: "ScorecardLevel", value: ScorecardLevel{}},

		{schema: "MetricAlertRule", value: MetricAlertRule{}},
		{schema: "MetricAlertRuleInput", value: MetricAlertRuleInput{}},
		{schema: "MetricAlertRuleWithStatus", value: MetricAlertRule{}},

		{schema: "StatusPage", value: StatusPage{}},
		{schema: "StatusPageCreate", value: StatusPageInput{}},
		{schema: "StatusPagePatch", value: StatusPageInput{}},
		{schema: "StatusPageComponent", value: StatusPageComponent{}},
		{schema: "StatusPageComponentInput", value: StatusPageComponentInput{}},

		{
			schema: "SleepSchedule",
			value:  SleepSchedule{},
			// Derived help text (provider CLI stop/start commands generated
			// from the resource's synced fields), not configuration: it
			// changes when the resource does, under a plan that changes
			// nothing.
			ignored: []string{"remediation"},
		},
		{schema: "SleepScheduleCreate", value: SleepScheduleCreate{}},
		{schema: "SleepScheduleUpdate", value: SleepScheduleUpdate{}},

		{schema: "ChangeFreeze", value: ChangeFreeze{}},
		{schema: "ChangeFreezeInput", value: ChangeFreezeInput{}},

		{schema: "CustomGraphFull", value: CustomGraph{}},
		{schema: "CustomGraphInput", value: CustomGraphInput{}},
		{schema: "CustomGraphUpdate", value: CustomGraphInput{}},

		{schema: "LogWorkspaceQuery", value: LogWorkspaceQuery{}},
		{schema: "LogWorkspaceQueryCreate", value: LogWorkspaceQueryInput{}},
		{schema: "LogWorkspaceQueryUpdate", value: LogWorkspaceQueryInput{}},
		{schema: "LogStreamSelector", value: LogStreamSelector{}},

		{schema: "CostVisibilityScope", value: CostVisibilityScope{}},
		{schema: "CostVisibilityScopeInput", value: CostVisibilityScopeInput{}},
		{schema: "ObjectAccessGrant", value: ObjectAccessGrant{}},
		{schema: "ObjectSharing", value: ObjectSharing{}},
		{schema: "ObjectSharingInput", value: ObjectSharingInput{}},
		{schema: "RoleDefaultDashboard", value: RoleDefaultDashboard{}},
		{schema: "SetDefaultDashboardRequest", value: SetDefaultDashboardRequest{}},

		{
			schema: "AiRequestSource",
			value:  AIRequestSource{},
			// Collection telemetry rather than configuration: the metadata keys
			// the last run saw (with request counts) and the bytes its query
			// scanned both change on every daily collection of a source nobody
			// edited. The settings page and the CLI show them.
			ignored: []string{"observedMetadataKeys", "lastQueryBytesScanned"},
		},
		{schema: "AiRequestSourceInput", value: AIRequestSourceInput{}},
		{
			schema: "AiRequestSourceKindOption",
			value:  AIRequestSourceKindOption{},
			// Picker presentation (labels, help text, the accounts that can
			// supply the kind). The provider reads this listing only for the
			// lookback cap, to recognise a clamped lookback_days.
			ignored: []string{
				"pluginName", "label", "description", "locationLabel",
				"queriesBillable", "acceptsPrefix", "helpUrl", "accounts",
			},
		},
		{schema: "AiAttributionDimension", value: AIAttributionDimension{}},
		{schema: "AiAttributionDimensionInput", value: AIAttributionDimensionInput{}},

		{schema: "RoleSummary", value: Role{}},
		{schema: "RoleCreateRequest", value: RoleInput{}},
		{schema: "RoleUpdateRequest", value: RoleInput{}},

		{
			schema: "SshKey",
			value:  SSHKey{},
			// Who registered the key. Real information, but it is a property of
			// a person rather than of the configuration, and a key imported into
			// Terraform would show a diff every time it changed hands.
			ignored: []string{"userId", "ownerEmail", "ownerName"},
		},
		{schema: "GenerateSshKeyRequest", value: GenerateSSHKeyRequest{}},
		{schema: "ImportSshKeyRequest", value: ImportSSHKeyRequest{}},
		{schema: "GeneratedSshKey", value: GeneratedSSHKey{}},
		{schema: "ImportedSshKey", value: GeneratedSSHKey{}},

		{schema: "Bastion", value: Bastion{}},
		{schema: "CreateBastionRequest", value: CreateBastionRequest{}},
		{schema: "CreateBastionResponse", value: CreatedBastion{}},

		{schema: "ApiKey", value: APIKey{}},
		{schema: "CreateApiKeyRequest", value: CreateAPIKeyRequest{}},
		{schema: "CreatedApiKey", value: CreatedAPIKey{}},

		{schema: "SshSnippet", value: SSHSnippet{}},
		{schema: "SshSnippetInput", value: SSHSnippetInput{}},

		{schema: "CreateAccountRequest", value: CreateAccountRequest{}},
		{schema: "CreateAccountResponse", value: CreatedAccount{}},
		{schema: "UpdateAccountRequest", value: UpdateAccountRequest{}},

		{schema: "ManagedAccount", value: ManagedAccount{}},
		{schema: "ManagedAccountInput", value: ManagedAccountInput{}},
		{schema: "ManagedAccountPricing", value: ManagedAccountPricing{}},
		{schema: "DiscountTreatment", value: DiscountTreatment{}},
		{schema: "BillingProfile", value: BillingProfile{}},
		{schema: "BillingProfileInput", value: BillingProfileInput{}},
		{schema: "BillingProfileBank", value: BillingProfileBank{}},
		{schema: "BillingProfileTaxRate", value: BillingProfileTaxRate{}},

		{schema: "SlackStatus", value: SlackStatus{}},
		{schema: "SlackInstallation", value: SlackInstallation{}},
		{schema: "SlackChannel", value: SlackChannel{}},
		{schema: "EventSubscription", value: EventSubscription{}},
		{schema: "EventSubscriptionInput", value: EventSubscriptionInput{}},
		{schema: "EventSubscriptionWithSecret", value: EventSubscriptionWithSecret{}},
		{schema: "SlackChannelCreate", value: SlackChannelCreate{}},
		{schema: "SlackChannelUpdate", value: SlackChannelUpdate{}},

		{schema: "MsTeamsWebhook", value: MSTeamsWebhook{}},
		{schema: "MsTeamsWebhookCreate", value: MSTeamsWebhookCreate{}},
		{schema: "MsTeamsWebhookUpdate", value: MSTeamsWebhookUpdate{}},

		{schema: "DigestSettings", value: DigestSettings{}},
		{schema: "DigestSettingsUpdate", value: DigestSettingsUpdate{}},
		{schema: "DigestEmailRecipient", value: DigestRecipient{}},
		{schema: "DigestEmailRecipientCreate", value: DigestRecipientInput{}},

		{
			schema: "AlertRule",
			value:  AlertRule{},
			// The list's own index. Storing it in Terraform state as well as in
			// the block order would record the same fact twice and invite the
			// two to disagree.
			ignored: []string{"position"},
		},
		{schema: "AlertRuleInput", value: AlertRuleInput{}},
		{schema: "AlertRulesResponse", value: AlertRulesResponse{}},

		// Shared by budgets, cost change alerts, anomaly settings and
		// efficiency settings; each of those checks also sees the field.
		{schema: "AlertEmailRecipients", value: AlertEmailRecipients{}},
		{schema: "AlertEmailMember", value: AlertEmailMember{}},
		{schema: "AlertEmailOptions", value: AlertEmailOptions{}},
		{schema: "AlertEmailSettings", value: AlertEmailSettings{}},
		{schema: "AlertEmailSettingsView", value: AlertEmailSettingsView{}},
		{schema: "AlertEmailSuppression", value: AlertEmailSuppression{}},

		{schema: "JitPolicy", value: JitPolicy{}},
		{schema: "JitPolicyInput", value: JitPolicyInput{}},
		{schema: "JitPolicyTarget", value: JitPolicyTarget{}},
		{schema: "OnCallSchedule", value: OnCallSchedule{}},
		{schema: "OnCallScheduleCreate", value: OnCallScheduleCreate{}},
		{schema: "OnCallScheduleUpdate", value: OnCallScheduleUpdate{}},
		{schema: "PagingProviderSettings", value: PagingProviderSettings{}},
		{
			schema: "PagingProviderAccount",
			value:  PagingProviderAccount{},
			// Capability labels for the Incidents tab (what the provider calls
			// an incident, and whether one can be acknowledged or resolved from
			// Infrawrench). No Terraform attribute derives from them.
			ignored: []string{"incidents"},
		},
		{schema: "OnCallParticipant", value: OnCallParticipant{}},
		{schema: "QuietHours", value: QuietHours{}},
		{schema: "EscalationPolicy", value: EscalationPolicy{}},

		{schema: "DriftAlertSettings", value: DriftAlertSettings{}},
		{schema: "DriftAlertSettingsUpdate", value: DriftAlertSettingsUpdate{}},
		{schema: "DoraSettings", value: DoraSettings{}},
		{schema: "DoraSettingsUpdate", value: DoraSettingsUpdate{}},
		{schema: "ExpiryAlertSettings", value: ExpiryAlertSettings{}},
		{schema: "ExpiryAlertSettingsUpdate", value: ExpiryAlertSettingsUpdate{}},
		{schema: "ExtendedSupportSettings", value: ExtendedSupportSettings{}},
		{schema: "ExtendedSupportSettingsUpdate", value: ExtendedSupportSettingsUpdate{}},
		{schema: "IdleFindingSettings", value: IdleFindingSettings{}},
		{schema: "IdleFindingSettingsUpdate", value: IdleFindingSettingsUpdate{}},
		{schema: "IdleRuleOverride", value: IdleRuleOverride{}},
		{schema: "PostureAlertSettings", value: PostureAlertSettings{}},
		{schema: "PostureAlertSettingsUpdate", value: PostureAlertSettingsUpdate{}},
		{schema: "VulnerabilitySettings", value: VulnerabilityAlertSettings{}},
		{schema: "VulnerabilitySettingsUpdate", value: VulnerabilityAlertSettingsUpdate{}},
		{schema: "SessionRecordingSettings", value: SessionRecordingSettings{}},
		{schema: "SessionRecordingSettingsUpdate", value: SessionRecordingSettingsUpdate{}},
		{schema: "SessionRecordingUsage", value: SessionRecordingUsage{}},

		{schema: "NetworkFlowSettings", value: NetworkFlowSettings{}},
		{schema: "NetworkFlowSettingsInput", value: NetworkFlowSettingsInput{}},
		{schema: "CryptoSettings", value: CryptoSettings{}},
		{schema: "CryptoSettingsUpdate", value: CryptoSettingsUpdate{}},
		{schema: "CryptoEndpoint", value: CryptoEndpoint{}},
		{schema: "CryptoEndpointCreate", value: CryptoEndpointCreate{}},
		{schema: "CryptoEndpointUpdate", value: CryptoEndpointUpdate{}},
		{schema: "CryptoEndpointProbe", value: CryptoEndpointProbe{}},
		{schema: "KubernetesNetworkSettings", value: KubernetesNetworkSettings{}},
		{schema: "NetworkFlowReport", value: NetworkFlowReport{}},
		{schema: "NetworkFlowReportInput", value: NetworkFlowReportInput{}},
		{schema: "NetworkFlowReportConfig", value: NetworkFlowReportConfig{}},
		{schema: "NetworkFlowReportFilters", value: NetworkFlowReportFilters{}},

		{schema: "CommitmentReport", value: CommitmentReport{}},
		{schema: "CommitmentReportInput", value: CommitmentReportInput{}},
		{schema: "CommitmentReportConfig", value: CommitmentReportConfig{}},
		{schema: "CommitmentReportFilters", value: CommitmentReportFilters{}},

		{schema: "JiraIntegration", value: JiraIntegration{}},
		{schema: "JiraIntegrationInput", value: JiraIntegrationInput{}},
		{schema: "LinearIntegration", value: LinearIntegration{}},
		{schema: "LinearIntegrationInput", value: LinearIntegrationInput{}},

		// GithubIssueRoute and GithubIacSource are `allOf` extensions of their
		// Input schemas (adding a required id) and GithubIssueRouteMatch is a
		// `oneOf`, so none of the three has top-level properties to compare;
		// the Input schemas below carry every field they do.
		{schema: "GithubIssueSettings", value: GithubIssueSettings{}},
		{schema: "GithubIssueSettingsInput", value: GithubIssueSettingsInput{}},
		{schema: "GithubIssueRouteInput", value: GithubIssueRoute{}},
		{schema: "GithubIacSourceInput", value: GithubIacSource{}},
		{schema: "GithubRepoRef", value: GithubRepoRef{}},
		// PrCheckRepository is an `allOf` extension of its Input (adding the
		// id and timestamps); the Go struct decodes every Input field.
		{schema: "PrCheckRepositoryInput", value: PrCheckRepository{}},
		{schema: "ComplianceControlSetting", value: ComplianceControlSetting{}},
		{schema: "ComplianceControlSettingInput", value: ComplianceControlSettingInput{}},
		{schema: "CompliancePackSchedule", value: CompliancePackSchedule{}},
		{schema: "CompliancePackScheduleInput", value: CompliancePackScheduleInput{}},
		{
			schema: "GithubIssuesStatus",
			value:  GithubIssuesStatus{},
			// What each GitHub App installation has accepted. GitHub-side state
			// an owner approves on GitHub, not configuration Terraform can write.
			// Whether the server verifies the GitHub App webhook, and its URL:
			// deployment state set by whoever runs the server, not by an org.
			ignored: []string{"installations", "webhookConfigured", "webhookUrl"},
		},

		{
			schema: "WorkflowSchedule",
			value:  WorkflowSchedule{},
			// Recomputed from the clock at read time, so it would change on
			// every refresh of a schedule nobody edited.
			ignored: []string{"nextRuns"},
		},
		{schema: "WorkflowScheduleInput", value: WorkflowScheduleInput{}},

		{
			schema: "Account",
			value:  Account{},
			// Server-managed provider OAuth connection state. It changes when
			// a provider revokes a grant, and fixing it means a browser
			// consent Terraform cannot run, so it has no place in state.
			ignored: []string{"oauthStatus"},
		},
		{
			schema: "Resource",
			value:  Resource{},
			// Unbounded provider-shaped blobs. Putting them in state would write
			// a resource's whole configuration (including anything sensitive in
			// it) into every state file that lists resources.
			ignored: []string{"fieldsJson", "outputsJson"},
		},
		{schema: "OrgMember", value: OrgMember{}},
		{
			schema: "PluginSummary",
			value:  PluginSummary{},
			// logoSvg is multi-kilobyte markup and credentialFields/preflight
			// describe a UI form. None of it belongs in Terraform state, so the
			// plugins data source drops all three rather than bloating every
			// state file that reads it. oauth describes the "Connect with X"
			// button, a browser consent flow Terraform cannot drive. sshTunnel,
			// jumpHost and kvBrowser tell the app's connect dialogs what to offer,
			// which is no more use in state than the form fields.
			ignored: []string{
				"logoSvg", "credentialFields", "preflight", "oauth",
				"sshTunnel", "jumpHost", "kvBrowser",
			},
		},

		// Infrawrench Hosting.
		{schema: "HostingProject", value: HostingProject{}},
		{schema: "HostingProjectCreate", value: HostingProjectCreate{}},
		{
			schema: "HostingProjectUpdate",
			value:  HostingProjectUpdate{},
			// canvas is where the app draws each node on the project's canvas,
			// layout and nothing else. The key is optional and the provider never
			// sends it, so a PATCH from Terraform keeps whatever layout people
			// arranged in the app instead of fighting it on every apply.
			ignored: []string{"canvas"},
		},
		{schema: "HostingProjectDetail", value: HostingProjectDetail{}},
		{schema: "HostingProjectSummary", value: HostingProjectSummary{}},
		{schema: "HostingProjectList", value: HostingProjectList{}},
		{schema: "HostingService", value: HostingService{}},
		{schema: "HostingServiceInput", value: HostingServiceInput{}},
		{schema: "HostingScaling", value: HostingScaling{}},
		{schema: "HostingBuildConfig", value: HostingBuildConfig{}},
		{schema: "HostingHealthCheck", value: HostingHealthCheck{}},
		{schema: "HostingEnvironment", value: HostingEnvironment{}},
		{schema: "HostingEnvironmentCreate", value: HostingEnvironmentCreate{}},
		{schema: "HostingEnvironmentUpdate", value: HostingEnvironmentUpdate{}},
		{schema: "HostingRoute", value: HostingRoute{}},
		{schema: "HostingRouteTarget", value: HostingRouteTarget{}},
		{schema: "HostingTargetLimits", value: HostingTargetLimits{}},
		{schema: "HostingRoutesReplace", value: HostingRoutesReplace{}},
		{schema: "HostingVariable", value: HostingVariable{}},
		{schema: "HostingVariableUpsert", value: HostingVariableUpsert{}},
		{schema: "HostingDomain", value: HostingDomain{}},
		{schema: "HostingDomainCreate", value: HostingDomainCreate{}},
		{schema: "HostingRegion", value: HostingRegion{}},
		{schema: "HostingPlacementOptions", value: HostingPlacementOptions{}},
		{schema: "HostingMetro", value: HostingMetro{}},
		{schema: "HostingArea", value: HostingArea{}},
		{schema: "HostingLocations", value: HostingLocations{}},
	}
}

// schemasKnownAbsent are objects this provider manages that the checked-in spec
// does not describe at all. Their routes exist and their OpenAPI *sources*
// exist, but openapi.json has not been regenerated since they landed. They are
// listed here so the gap is visible rather than merely absent, and so that
// regenerating the spec makes this test start covering them.
//
// It was emptied by the 1.76.0 regeneration, which brought the paging-provider
// schemas into the document, and again by 1.99.0, which brought in
// NetworkFlowSettingsInput, by 1.138.0, which brought in the quantum
// readiness schemas, and by 1.139.0, which described the Infrawrench Hosting
// schemas (wire_hosting.go). Keeping the list and its test rather than
// deleting them is deliberate: the next object added ahead of a spec refresh
// goes here, and the test then says out loud when the refresh catches up.
var schemasKnownAbsent = []string{}

func loadSpecSchemas(t *testing.T) map[string]map[string]any {
	t.Helper()

	path, err := filepath.Abs(specRelativePath)
	if err != nil {
		t.Fatalf("resolving spec path: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		// The provider is meant to be extractable into its own repository, at
		// which point the monorepo spec is simply not there. Skipping keeps it
		// buildable standalone without pretending the check ran.
		t.Skipf("OpenAPI document not available at %s (%v); skipping the wire drift check", path, err)
	}

	var doc struct {
		Components struct {
			Schemas map[string]struct {
				Properties map[string]any `json:"properties"`
			} `json:"schemas"`
		} `json:"components"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parsing %s: %v", path, err)
	}

	out := make(map[string]map[string]any, len(doc.Components.Schemas))
	for name, schema := range doc.Components.Schemas {
		out[name] = schema.Properties
	}
	return out
}

// jsonFieldNames returns the wire names a struct decodes, following the same
// rules encoding/json does.
func jsonFieldNames(value any) map[string]bool {
	names := map[string]bool{}
	t := reflect.TypeOf(value)
	for i := 0; i < t.NumField(); i++ {
		tag := t.Field(i).Tag.Get("json")
		if tag == "-" {
			continue
		}
		name, _, _ := strings.Cut(tag, ",")
		if name == "" {
			name = t.Field(i).Name
		}
		names[name] = true
	}
	return names
}

func TestWireStructsCoverSpecSchemas(t *testing.T) {
	schemas := loadSpecSchemas(t)

	for _, check := range specChecks() {
		t.Run(check.schema, func(t *testing.T) {
			properties, ok := schemas[check.schema]
			if !ok {
				t.Fatalf("schema %q is not in the OpenAPI document; if it was removed, "+
					"drop it from specChecks, and if it was renamed, update the name here",
					check.schema)
			}

			decoded := jsonFieldNames(check.value)
			ignored := map[string]bool{}
			for _, name := range check.ignored {
				ignored[name] = true
			}

			var missing []string
			for property := range properties {
				if !decoded[property] && !ignored[property] {
					missing = append(missing, property)
				}
			}
			sort.Strings(missing)
			if len(missing) > 0 {
				t.Errorf("%s: the API describes properties the provider silently drops: %s\n"+
					"Either decode them in wire.go, or add them to this check's ignored list with a reason.",
					check.schema, strings.Join(missing, ", "))
			}

			// A stale ignore entry hides a field that has come back.
			for _, name := range check.ignored {
				if _, present := properties[name]; !present {
					t.Errorf("%s: ignored property %q is no longer in the spec; remove it from the ignored list",
						check.schema, name)
				}
			}
		})
	}
}

// TestKnownAbsentSchemasAreStillAbsent makes the spec's staleness a fact the
// test suite states out loud. When openapi.json is regenerated these schemas
// appear, this test fails, and whoever regenerated it is told to move them into
// specChecks so they start being covered.
func TestKnownAbsentSchemasAreStillAbsent(t *testing.T) {
	schemas := loadSpecSchemas(t)

	var appeared []string
	for _, name := range schemasKnownAbsent {
		if _, present := schemas[name]; present {
			appeared = append(appeared, name)
		}
	}
	if len(appeared) > 0 {
		t.Fatalf("these schemas are now in the OpenAPI document: %s\n"+
			"Move them from schemasKnownAbsent into specChecks so their wire structs are checked.",
			strings.Join(appeared, ", "))
	}
	if len(schemasKnownAbsent) == 0 {
		t.Log("every schema this provider manages is described by openapi.json")
		return
	}
	t.Logf("%d schemas this provider manages are still missing from openapi.json: %s",
		len(schemasKnownAbsent), strings.Join(schemasKnownAbsent, ", "))
}
