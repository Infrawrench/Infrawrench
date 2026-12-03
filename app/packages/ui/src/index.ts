export { useUIStore } from "./store/ui.store.js";
export type { WorkspaceTab, WorkspaceTabTarget } from "./store/ui.store.js";
export {
  getWorkspaceTabFallbackTitle,
  getWorkspaceTabId,
  normalizeResourceId,
  workspaceTabTargetsEqual,
} from "./store/ui.store.js";

export { WorkspaceTabsViewport } from "./workspace/WorkspaceTabsViewport.js";
export { lazyPanel } from "./workspace/lazy-panel.js";
export { WorkspaceTabProvider, useTabId } from "./workspace/WorkspaceTabContext.js";
// Shared by GlobalTabBar (aria-controls) and WorkspaceTabsViewport
// (id / aria-labelledby); exported so a host that renders its own tab strip or
// panel container keeps the pair in agreement.
export {
  workspaceTabDomId,
  workspaceTabPanelDomId,
  workspaceTabPanelProps,
} from "./workspace/tab-dom-ids.js";

export { AgentsPanel } from "./agents/AgentsPanel.js";
export {
  AGENT_BOOTSTRAP_COMPLETE_MARKERS,
  AGENT_CLI_INSTALL_SNIPPET,
  AGENT_MISE_SNIPPET,
  AGENT_NPM_PREFIX_SNIPPET,
  AGENT_SETUP_FAILED_LOG_PREFIX,
  AGENT_SETUP_LOCK_SNIPPET,
  AGENT_SETUP_STEP_PREFIX,
  AGENT_SYSTEM_PACKAGES_SNIPPET,
  agentToolAuthStatusCommand,
  agentToolCommand,
  agentToolLabel,
  agentToolLoginCommand,
  agentToolPackage,
  bootstrapReportedComplete,
  buildAgentBootstrapCommand,
  buildAgentLaunchCommand,
  buildAgentRepoSetupCommand,
  isCloneableGitRepo,
} from "./agents/launch-command.js";
export type {
  AgentBootstrapCommandInput,
  AgentLaunchCommandInput,
} from "./agents/launch-command.js";
export {
  AGENT_ENV_REMOTE_PATH,
  buildAgentEnvFile,
  resolveAgentEnvTemplate,
} from "./agents/repo-config.js";
export {
  agentSurfaceOrDefault,
  agentSurfaceRequiresRepo,
  agentSurfaceUsesTool,
  buildT3CodeBootstrapCommand,
  buildT3CodeConnectCommand,
  buildT3CodeLogoutCommand,
  buildT3CodePolicyApplyCommand,
  buildT3CodeStatusCommand,
  createT3CodeSetupPlan,
  isT3CodeSurface,
  parseT3CodeConnectStatus,
  planT3CodePolicyRollout,
  resolveT3CodeAccess,
  sameT3CodePolicy,
  t3CodePolicyApplyFailure,
  T3_CODE_POLICY_APPLY_EXIT,
  t3CodeAccessOrDefault,
  t3CodeConnectNextStep,
  T3_CODE_HOSTED_APP_URL,
  T3_CODE_TAILSCALE_PLUGIN_ID,
  T3_CODE_NODE_ENGINE_RANGE,
  T3_CODE_NODE_VERSION,
  T3_CODE_PROJECTS_DIR,
} from "./agents/t3-code.js";
export {
  buildNibbletsAppLinksFile,
  buildNibbletsAppLinksWriteCommand,
  buildNibbletsBootstrapCommand,
  buildNibbletsSignInCommand,
  createNibbletsSetupPlan,
  DEFAULT_NIBBLETS_LINK_SCOPES,
  isNibbletsSurface,
  NIBBLETS_APP_LINKS_FILE,
  NIBBLETS_CONNECT_URL,
  NIBBLETS_DIR,
  NIBBLETS_INSTALL_URL,
  NIBBLETS_PLATFORM,
  NIBBLETS_PORT,
} from "./agents/nibblets.js";
export type { NibbletsBootstrapCommandInput } from "./agents/nibblets.js";
export type {
  T3CodeBootstrapCommandInput,
  T3CodeConnectCommandInput,
  T3CodeConnectStatus,
  T3CodePolicyApplyCommandInput,
  T3CodePolicyRolloutStep,
  T3CodePolicyRolloutTarget,
} from "./agents/t3-code.js";
export {
  compactT3CodePolicy,
  emptyT3CodePolicy,
  serializeT3CodePolicy,
  t3CodePolicyOrNull,
  validateT3CodePolicy,
  T3_CODE_POLICY_PATH,
} from "./agents/t3-policy.js";
export type {
  T3CodePolicy,
  T3CodePolicyIssue,
  T3CodePolicyValidation,
} from "./agents/t3-policy.js";
export type {
  AgentClient,
  AgentCreateBody,
  AgentGitWorkRequest,
  AgentLaunchDefaults,
  AgentOpenSessionResult,
  AgentRepoConfig,
  AgentRepoResourceSpec,
  AgentRuntimeLanguage,
  AgentRuntimePlan,
  AgentRuntimeVersionSource,
  AgentServiceInstall,
  AgentSession,
  AgentSettings,
  AgentSetupPlan,
  AgentSshTarget,
  AgentStatus,
  AgentSurface,
  AgentT3PolicyApplyOutcome,
  AgentT3PolicyApplyRequest,
  AgentT3PolicyApplyResult,
  AgentT3PolicyApplyServerResult,
  AgentTool,
  AgentVmAccount,
  T3CodeAccess,
} from "./agents/types.js";
export { NO_AGENT_LAUNCH_DEFAULTS } from "./agents/types.js";
export { closeSshTabsForAgentTarget, openAgentSshTerminalTab } from "./agents/open-ssh-tab.js";
export type { AgentSshTabTarget, OpenAgentSshTerminalTabInput } from "./agents/open-ssh-tab.js";

export {
  ApprovalCard,
  ApprovalsInbox,
  formatExpiry,
  PromptHost,
  requestWorkflowPrompt,
  resolveWorkflowPrompt,
  WORKFLOW_PROMPT_EVENT,
  WorkflowDashboardCard,
  WorkflowEditorView,
  WorkflowIcon,
  WorkflowRunHistory,
  WorkflowsPanel,
} from "./workflows/index.js";
export type {
  ApprovalCardProps,
  ApprovalsClient,
  ApprovalsInboxProps,
  WorkflowApprovalStatus,
  MetricValue,
  PromptHostProps,
  PromptSpec,
  WorkflowPromptRequest,
  BudgetIntegration,
  BudgetOption,
  DebugSession,
  GitIntegration,
  GitRepoOption,
  StoredWorkflowMetricDef,
  WorkflowCardMetric,
  WorkflowClient,
  WorkflowDashboardCardData,
  WorkflowDashboardCardProps,
  WorkflowApprovalRow,
  WorkflowMetricDef,
  WorkflowMetricRow,
  WorkflowSecretSummary,
  WorkflowRunHistoryProps,
  WorkflowRunLog,
  WorkflowRunResult,
  WorkflowRunRow,
  WorkflowSaveBody,
  WorkflowSummary,
  WorkflowTrigger,
} from "./workflows/index.js";

export { SchemaRenderer, StatusDotNodeRenderer } from "./components/renderer/SchemaRenderer.js";

export { MetricChart } from "./components/charts/MetricChart.js";
export { SparklineChart } from "./components/charts/SparklineChart.js";

export * from "./command-palette/index.js";
export { SpotlightSearch } from "./components/SpotlightSearch.js";
export type {
  SpotlightMode,
  SpotlightSearchProps,
  SpotlightResult,
} from "./components/SpotlightSearch.js";
export { MultiSelect } from "./components/MultiSelect.js";
export type {
  MultiSelectProps,
  MultiSelectOption,
  MultiSelectStatus,
} from "./components/MultiSelect.js";

export { GlobalTabBar } from "./components/GlobalTabBar.js";
export { SectionTabs } from "./components/SectionTabs.js";
export type { SectionTab, SectionTabsProps } from "./components/SectionTabs.js";
export type { GlobalTabBarProps } from "./components/GlobalTabBar.js";

export { DashboardCard } from "./components/dashboard/DashboardCard.js";
export { DashboardGrid } from "./components/dashboard/DashboardGrid.js";
export {
  DashboardDefaultMenu,
  type DashboardDefaultClient,
  type DashboardDefaultMenuProps,
} from "./components/dashboard/DashboardDefaultMenu.js";

export { SidebarItem } from "./components/sidebar/SidebarItem.js";
export { SidebarSection } from "./components/sidebar/SidebarSection.js";
export {
  SidebarHomeButton,
  SidebarToolsButton,
  SidebarToolsLauncher,
} from "./components/sidebar/SidebarTools.js";
export type { SidebarToolDef } from "./components/sidebar/SidebarTools.js";
// The products the app is presented as. Hosts load the Home panel by its
// module subpath (`@infrawrench/ui/products/ProductsHomePanel`), never from
// this barrel (see `lazyPanel`); it is exported here so the build emits it.
export { ProductsHomePanel } from "./products/ProductsHomePanel.js";
export { AppPicker } from "./products/AppPicker.js";
export type { AppPickerProps } from "./products/AppPicker.js";
export type { ProductsHomePanelProps } from "./products/ProductsHomePanel.js";
export {
  PRODUCTS,
  PRODUCT_IDS,
  findProduct,
  groupToolsByProduct,
  isProductId,
  productForTool,
  showsInfrastructureSidebar,
  toolKeyForTabTarget,
} from "./products/registry.js";
export type { ProductDef, ProductId } from "./products/registry.js";
export {
  PRODUCT_POLICY_CHANGED_EVENT,
  notifyProductPolicyChanged,
  useDisabledProductsFrom,
  withoutDisabledProducts,
} from "./products/policy.js";
export {
  SidebarApps,
  SidebarRecentTools,
  useRecentTools,
  useShowsInfrastructureSidebar,
} from "./products/sidebar.js";

export { OrgSwitcher } from "./components/OrgSwitcher.js";
export type { OrgSwitcherProps, OrgEntry } from "./components/OrgSwitcher.js";

export { FileBrowser } from "./components/FileBrowser.js";
export type { FileBrowserProps } from "./components/FileBrowser.js";

export { ErrorNotice } from "./components/ErrorNotice.js";
export type { ErrorNoticeProps } from "./components/ErrorNotice.js";

export { AccountResourceSections } from "./components/AccountResourceSections.js";
export {
  getVisibleAccountCategories,
  pickDefaultAccountSectionId,
} from "./components/AccountResourceSections.utils.js";
export type {
  AccountResourceSectionsProps,
  SectionTypeDef,
  SectionResource,
  SectionCategoryState,
} from "./components/AccountResourceSections.js";

export { Modal } from "./components/Modal.js";
export {
  ShareDialog,
  createSharingClient,
  type ShareTarget,
  type SharingClient,
  type SharingPrincipalOption,
} from "./sharing/ShareDialog.js";
export { ConfirmDeleteModal } from "./components/ConfirmDeleteModal.js";
export { AddAccountModal } from "./components/AddAccountModal.js";
export { ManageAccountsModal } from "./components/ManageAccountsModal.js";
export type {
  ManageAccountsModalProps,
  ManagedAccountGroup,
} from "./components/ManageAccountsModal.js";
export type {
  PluginInfo,
  BastionOption,
  AccountReferenceOption,
} from "./components/AddAccountModal.js";
export { EditCredentialsModal } from "./components/EditCredentialsModal.js";
export {
  ProviderOAuthConnectPanel,
  ProviderOAuthConnectedChip,
  ProviderOAuthDivider,
  ProviderOAuthReconnectBadge,
  ProviderOAuthReconnectBanner,
  isProviderOAuthCancelled,
  oauthTokenFieldKey,
  useProviderOAuthConnect,
} from "./components/ProviderOAuth.js";
export type {
  ConnectProviderOAuth,
  ProviderOAuthInfo,
  ProviderOAuthResult,
} from "./components/ProviderOAuth.js";
export type {
  CredentialFieldOption,
  LoadCredentialOptions,
} from "./components/ProviderOptionsField.js";
export {
  CredentialPreflightPanel,
  CredentialPreflightModal,
} from "./components/CredentialPreflightPanel.js";
export type {
  CredentialPreflightPanelProps,
  CredentialPreflightModalProps,
} from "./components/CredentialPreflightPanel.js";
export {
  ConnectionProductsPicker,
  ConnectionProductsModal,
  ConnectionProductsNotice,
  selectedConnectionProducts,
} from "./components/ConnectionProducts.js";
export type {
  ConnectionProductsPickerProps,
  ConnectionProductsModalProps,
  ConnectionProductsNoticeProps,
} from "./components/ConnectionProducts.js";
export { DockerActionsPanel } from "./components/DockerActionsPanel.js";
export { SshFanoutView } from "./components/SshFanoutView.js";
export type {
  SshFanoutViewProps,
  SshFanoutTargetInfo,
  SshFanoutSnippetInfo,
  SshFanoutRunRequest,
  SshFanoutRunOutcome,
} from "./components/SshFanoutView.js";
export { KvConsole } from "./components/KvConsole.js";
export { tokenize, formatRedisResult } from "./components/KvConsole.utils.js";
export type { KvConsoleProps } from "./components/KvConsole.js";
export { MongoDocumentBrowser } from "./components/MongoDocumentBrowser.js";
export type { MongoDocumentBrowserProps } from "./components/MongoDocumentBrowser.js";
export { FirestoreDocumentBrowser } from "./components/FirestoreDocumentBrowser.js";
export type { FirestoreDocumentBrowserProps } from "./components/FirestoreDocumentBrowser.js";
export { PromptNoSqlCommandModal } from "./components/PromptNoSqlCommandModal.js";
export type { PromptNoSqlCommandModalProps } from "./components/PromptNoSqlCommandModal.js";
export { DashboardAddMenu } from "./components/DashboardAddMenu.js";
// KPI and text cards, and the resizable grid both dashboard views lay out.
export * from "./dashboard-widgets/index.js";

export { DetailView } from "./components/detail/DetailView.js";
export { AssociationPicker } from "./components/detail/AssociationPicker.js";
export type {
  RerollSelection,
  ProviderResource,
  PeerPaneData,
  ChildResource,
  ChildResourceGroup,
} from "./components/detail/DetailView.js";
export { PeerPaneView } from "./components/detail/PeerPaneView.js";
export { replacePeerPaneCount } from "./components/detail/PeerPaneView.utils.js";
export type {
  PeerPaneViewProps,
  PeerPanePortForwardEntry,
} from "./components/detail/PeerPaneView.js";
export { ImportYamlModal } from "./components/ImportYamlModal.js";
export type { ImportYamlModalProps } from "./components/ImportYamlModal.js";
export type { QueryResult } from "./components/detail/SqlEditorView.js";
export { ManifestEditorView } from "./components/detail/ManifestEditorView.js";
export { BucketPolicyEditor } from "./components/detail/BucketPolicyEditor.js";
export { DescribeView } from "./components/detail/DescribeView.js";
export { LogsView } from "./components/detail/LogsView.js";
export { ChatPanel } from "./components/detail/ChatPanel.js";
export { PublishPanel } from "./components/detail/PublishPanel.js";
export { SpeechPanel } from "./components/detail/SpeechPanel.js";
export { ArtifactRegistryView } from "./components/detail/ArtifactRegistryView.js";
export type {
  ArtifactListParams,
  ArtifactListResult,
} from "./components/detail/ArtifactRegistryView.js";
export { KvBrowserView } from "./components/detail/KvBrowserView.js";
export type { KvBrowserListParams } from "./components/detail/KvBrowserView.js";

export { FieldRenderer } from "./components/create-resource/index.js";
export type {
  FieldRendererProps,
  SshKeyPickerCallbacks,
} from "./components/create-resource/index.js";
export { SelectPicker } from "./components/create-resource/index.js";
export { RegionPicker } from "./components/create-resource/index.js";
export { SizePicker } from "./components/create-resource/index.js";
export { SizeCard } from "./components/create-resource/index.js";
export { DiskSlider } from "./components/create-resource/index.js";
export { ImagePicker } from "./components/create-resource/index.js";
export { ImageRow } from "./components/create-resource/index.js";
export { DiskPicker } from "./components/create-resource/index.js";
export { SshKeyPicker } from "./components/create-resource/index.js";
export type {
  SshKeyPickerProps,
  SshKeyEntry,
  SystemSshKey,
  AgentSshKey,
} from "./components/create-resource/index.js";
export { ResourcePicker } from "./components/create-resource/index.js";
export type {
  ResourcePickerOption,
  ResourcePickerCallbacks,
  FieldActionCallbacks,
} from "./components/create-resource/index.js";

export { DndShell } from "./dnd/DndShell.js";
export type { DndShellProps } from "./dnd/DndShell.js";
export { ResourceTile } from "./dnd/ResourceTile.js";
export type { ResourceTileProps } from "./dnd/ResourceTile.js";
export { DraggableChildTile } from "./dnd/DraggableChildTile.js";
export type { DraggableChildTileProps } from "./dnd/DraggableChildTile.js";
export {
  CreateTile,
  ShowcaseLines,
  TileFrame,
  TileSkeleton,
  TILE_SIZE_CLASS,
} from "./dnd/TileFrame.js";
export type { TileFrameProps } from "./dnd/TileFrame.js";
export { ResourceTypeIcon, inferIconKey } from "./components/icons/ResourceTypeIcon.js";
export { DroppableDashboardItem } from "./dnd/DroppableDashboardItem.js";
export type { DroppableDashboardItemProps } from "./dnd/DroppableDashboardItem.js";
export { DroppableDashboardArea } from "./dnd/DroppableDashboardArea.js";
export type { DroppableDashboardAreaProps } from "./dnd/DroppableDashboardArea.js";
// Card ordering is pure and mobile renders the same dashboards, so it lives in
// client-core; re-exported here because web and desktop import it from `ui`.
export {
  dashboardCardId,
  parseDashboardCardId,
  orderDashboardCards,
  moveDashboardCard,
  cardOrderIndex,
} from "@infrawrench/client-core";
export type {
  DashboardCardKind,
  DashboardCardRef,
  OrderableDashboardCard,
} from "@infrawrench/client-core";
export { SortableDashboardCard } from "./dnd/SortableDashboardCard.js";
export type { SortableDashboardCardProps } from "./dnd/SortableDashboardCard.js";
export { SortableContext, rectSortingStrategy, arrayMove } from "@dnd-kit/sortable";
export { DraggableSidebarResource } from "./dnd/DraggableSidebarResource.js";
export type { DraggableSidebarResourceProps } from "./dnd/DraggableSidebarResource.js";
export type { DraggableResource, DraggableWorkflow } from "./dnd/types.js";

export {
  homeTabTarget,
  dashboardTabTarget,
  accountTabTarget,
  agentsTabTarget,
  costsTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
  graphTabTarget,
  logsTabTarget,
  changesTabTarget,
  expiringTabTarget,
  postureTabTarget,
  cryptoTabTarget,
  vulnerabilitiesTabTarget,
  complianceTabTarget,
  accessReviewTabTarget,
  jitAccessTabTarget,
  backupsTabTarget,
  wallboardTabTarget,
  calendarTabTarget,
  runbooksTabTarget,
  queryMonitorsTabTarget,
  slosTabTarget,
  servicesTabTarget,
  deliveryTabTarget,
  ciTabTarget,
  hostingTabTarget,
  projectTabTarget,
  dnsTabTarget,
  iacTabTarget,
  environmentDiffTabTarget,
  environmentsTabTarget,
  envFilesTabTarget,
  sshFanoutTabTarget,
  metricAlertsTabTarget,
  probesTabTarget,
  heartbeatsTabTarget,
  statusPagesTabTarget,
  quotasTabTarget,
  priceCatalogTabTarget,
  migrationEstimatesTabTarget,
  incidentsTabTarget,
  offboardingTabTarget,
  chatTabTarget,
  workflowsTabTarget,
  settingsTabTarget,
  resourceTabTarget,
  resourceSshTabTarget,
  resourceSftpTabTarget,
  resourceAppsTabTarget,
  linuxAppTabTarget,
  navigateToWorkspaceTarget,
} from "./workspace-tabs.js";
export type { RouteNavigator } from "./workspace-tabs.js";

// Dependency graph: pure model/layout in client-core (shared contract home);
// re-exported here because web and desktop import it from `ui`.
export {
  buildDependencyGraph,
  directDependencies,
  collectDependents,
  collectDependentsWithDepth,
  collectDependencies,
  layoutDependencyGraph,
  dependencyEdgeLabel,
  summarizeBlastRadius,
  blastRadiusSeverity,
  blastRadiusHeadline,
  blastRadiusReferenceLabel,
  collapseIdenticalNodes,
  inferDependencyEdges,
  collectDependencyRules,
  dependencyRuleKey,
  focusPrefilterTokens,
} from "@infrawrench/client-core";
export type {
  DependencyGraphNode,
  DependencyGraphEdge,
  DependencyEdgeKind,
  DependencyGraphData,
  DependencyGraphModel,
  DependencyNeighbor,
  ResourceDependencies,
  DependencyGraphLayout,
  DependencyGraphLayoutOptions,
  CollapsedDependencyGraph,
  InferenceResource,
  InferDependencyEdgesOptions,
  InferredDependencyEdges,
  DependencyRuleSet,
} from "@infrawrench/client-core";
export { DependencyGraphView } from "./components/graph/DependencyGraphView.js";
export { ResourceDependenciesPanel } from "./components/graph/ResourceDependenciesPanel.js";
export { GraphIcon } from "./components/graph/GraphIcon.js";

export { CreateResourceModal } from "./components/CreateResourceModal.js";
export type { CreateResourceModalProps } from "./components/CreateResourceModal.js";

export { CostEstimateBreakdown, CostEstimateChip } from "./components/CostEstimateChip.js";
export type {
  CostEstimateBreakdownProps,
  CostEstimateChipProps,
} from "./components/CostEstimateChip.js";
export { EditResourceModal } from "./components/EditResourceModal.js";
export type { EditResourceModalProps } from "./components/EditResourceModal.js";
export { TunnelSshAttachModal } from "./components/detail/TunnelSshAttachModal.js";
export type {
  TunnelSshAttachModalProps,
  TunnelSshAttachResult,
  TunnelSshAttachStep,
  TunnelSshAttachZone,
  TunnelSshAttachKey,
  TunnelServiceType,
} from "./components/detail/TunnelSshAttachModal.js";

export { CredentialExportModal } from "./components/CredentialExportModal.js";
export type { CredentialExportModalProps } from "./components/CredentialExportModal.js";
export { TerraformExportModal } from "./components/TerraformExportModal.js";
export type { TerraformExportModalProps } from "./components/TerraformExportModal.js";
export { useCreateResourceForm } from "./hooks/useCreateResourceForm.js";
export { useWorkspaceTabHandlers } from "./hooks/useWorkspaceTabHandlers.js";
export { useWorkspaceTabDocumentTitle } from "./hooks/useDocumentTitle.js";
export type {
  CreateResourceCallbacks,
  CreateResourceFormState,
} from "./hooks/useCreateResourceForm.js";

export {
  formatSize,
  formatDate,
  groupBy,
  formatErrorMessage,
  evaluateShowWhen,
  buildDefaultFields,
  deriveSSHUsername,
  pickQuickConnectKeyId,
  RESOURCES_CHANGED_EVENT,
  REFRESH_RESOURCE_EVENT,
  NAVIGATE_TO_RESOURCE_EVENT,
  INVOKE_PLUGIN_ACTION_EVENT,
  PROMPT_NOSQL_COMMAND_EVENT,
  REROLL_PARENT_OUTPUT_EVENT,
  dispatchResourcesChanged,
  dispatchRefreshResource,
  dispatchNavigateToResource,
  dispatchInvokePluginAction,
  dispatchPromptNoSqlCommand,
  dispatchRerollParentOutput,
  getListableResourceTypes,
  getAccountRootType,
  buildChildResourceGroups,
  resourceTabTitle,
} from "./utils.js";
export type {
  TransferEntry,
  ResourcesChangedDetail,
  NavigateToResourceDetail,
  InvokePluginActionDetail,
  PromptNoSqlCommandDetail,
  RerollParentOutputDetail,
} from "./utils.js";

export { parseNumericInputValue } from "./form-values.js";

export { useChartTheme } from "./chart-theme.js";
export { getTerminalTheme } from "./terminal-theme.js";
export type { TerminalThemeColors } from "./terminal-theme.js";
export {
  getTerminalAccessibleName,
  getTerminalContainerProps,
  getXtermTerminalOptions,
  hideXtermScrollbar,
} from "./xterm-options.js";
export type { TerminalDescription } from "./xterm-options.js";
export { attachTerminalClipboard, pastedImageFilename } from "./terminal-clipboard.js";
export {
  createTerminalLinkHandler,
  normalizeTerminalLinkUrl,
  openTerminalLinkInNewTab,
} from "./terminal-links.js";
export type { TerminalLinkHandler, TerminalLinkHandlerOptions } from "./terminal-links.js";
export type {
  ClipboardTerminal,
  AttachTerminalClipboardHandle,
  AttachTerminalClipboardOptions,
  TerminalPastedImage,
} from "./terminal-clipboard.js";
export { attachAltBufferScrollHandler } from "./xterm-scroll.js";
export type { ScrollableTerminal, AttachAltBufferScrollHandle } from "./xterm-scroll.js";
export { buildInitialShellCommand, shellQuote } from "./terminal-shell.js";

export {
  CUSTOM_SSH_TUNNEL_PRESET,
  buildSshTunnelCredentials,
  sshTunnelPresets,
} from "./ssh-tunnel-presets.js";
export type { SshTunnelPlugin, SshTunnelPreset } from "./ssh-tunnel-presets.js";

export { runDockerSetupScript } from "./docker-setup-script.js";
export type {
  DockerSetupStep,
  DockerSetupResult,
  DockerSetupContext,
} from "./docker-setup-script.js";

export { FirestoreMongoPeerShell } from "./components/FirestoreMongoPeerShell.js";
export type {
  FirestoreMongoPeerShellProps,
  MongoPeerAccount,
} from "./components/FirestoreMongoPeerShell.js";

export { Toaster, ToastRow, toast, useToast, useToastStore } from "./components/Toast/index.js";
export type { Toast, ToastAction, ToastOptions, ToastVariant } from "./components/Toast/index.js";

export { SshKeyRadioGroup, SshKeyRadioItem } from "./components/SshKeyRadioGroup.js";
export type {
  SshKeyRadioGroupProps,
  SshKeyRadioItemProps,
  SshKeyRadioOption,
} from "./components/SshKeyRadioGroup.js";

export type {
  Account,
  AccountListItem,
  AccountOAuthStatus,
  Dashboard,
  SshKey,
  Bastion,
  BillingStatus,
  InvitationSummary,
  Resource,
  ResourceTypeSummary,
  AccountDetail,
  Recipient,
  SubscriptionStatus,
  TeamMember,
} from "./api-types.js";

/**
 * Notification-routing contract (Slack, Microsoft Teams, mobile push). The
 * definitions live in `@infrawrench/client-core` next to the fetch helpers
 * mobile calls; web drives the same endpoints through its own cookie-auth
 * `apiGet`, so it takes the types from here.
 */
export type {
  SlackStatus,
  SlackInstallation,
  SlackChannel,
  SlackAvailableChannel,
  SlackTestResult,
  AddSlackChannelArgs,
  MsTeamsStatus,
  MsTeamsWebhook,
  MsTeamsTestResult,
  AddMsTeamsWebhookArgs,
  DigestSettings,
  DigestSettingsPatch,
  DigestSendResult,
  DigestTransportResult,
  DigestEmailRecipient,
  DigestSendDay,
  DigestStatus,
  PushDeviceSummary,
  PushPreferences,
  PushNotificationData,
} from "@infrawrench/client-core";

/**
 * Change-timeline contract + formatting. Pure and shared with future hosts,
 * so it lives in `@infrawrench/client-core`; re-exported here because web and
 * desktop import shared pieces from `ui`.
 */
export {
  CHANGE_KIND_LABELS,
  DEFAULT_DRIFT_ALERT_SETTINGS,
  DRIFT_ALERT_LIMITS,
  formatChangeValue,
  summarizeChange,
  type DriftAlertSettings,
  type DriftAlertSettingsPatch,
  type ResourceChangeKind,
  type ResourceFieldChange,
  type ResourceChangeEntry,
} from "@infrawrench/client-core";
export {
  IssueIndicator,
  StatusIssueIndicator,
  type IssueTone,
} from "./components/IssueIndicator.js";
export { statusIssueTone } from "./components/schema-tokens.js";
export { ChangesIcon } from "./components/icons/ChangesIcon.js";
export { IacIcon } from "./components/icons/IacIcon.js";
export { LogsIcon } from "./components/icons/LogsIcon.js";
export {
  ArrowIcon,
  ChevronIcon,
  CloseIcon,
  CloudIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  RefreshIcon,
  ResizeIcon,
  SettingsIcon,
  UploadIcon,
  WarningIcon,
  PinIcon,
  PlusIcon,
  TerminalIcon,
  PortForwardIcon,
  StopIcon,
  type ChromeIconProps,
  type IconDirection,
} from "./components/icons/ChromeIcons.js";

/**
 * Expiry radar: the pure contract (feed computation, wire types, settings
 * helpers) lives in `@infrawrench/client-core` so mobile and the CLI share
 * one definition; re-exported here because web and desktop import it from
 * `ui`.
 */
export {
  computeExpiryFeed,
  fetchExpiring,
  getExpirySettings,
  updateExpirySettings,
  itemsWithinLead,
  EXPIRY_KIND_LABELS,
  EXPIRY_SEVERITIES,
  DEFAULT_EXPIRY_LEAD_DAYS,
} from "@infrawrench/client-core";
export type {
  ExpiryFieldRule,
  ExpiryItem,
  ExpiryKind,
  ExpiryListResponse,
  ExpiryScanAccount,
  ExpiryScanInput,
  ExpiryScanPlugin,
  ExpiryScanResource,
  ExpiryScanResourceType,
  ExpirySettings,
  ExpirySettingsPatch,
  ExpirySeverity,
} from "@infrawrench/client-core";
export { ExpirySection, formatDaysRemaining } from "./expiry/ExpirySection.js";
/**
 * Quota radar: how close each account is to its provider's enforced limits.
 * The pure contract (trend fit, severity buckets, formatters) lives in
 * `@infrawrench/client-core` so the poller, the digest and any future CLI
 * share one definition of "over threshold"; re-exported here because web and
 * desktop import it from `ui`.
 */
export {
  alertableQuotas,
  computeQuotaTrend,
  fitQuotaSlope,
  formatDaysToExhaustion,
  formatQuotaAmount,
  formatQuotaUtilization,
  quotaSeverity,
  sortQuotaRows,
  DEFAULT_QUOTA_THRESHOLD,
  QUOTA_ALERT_LIMITS,
  QUOTA_SEVERITIES,
  QUOTA_SEVERITY_LABELS,
  QUOTA_TREND_HORIZON_DAYS,
} from "@infrawrench/client-core";
export type {
  QuotaAccountStatus,
  QuotaListResponse,
  QuotaRow,
  QuotaSettings,
  QuotaSettingsPatch,
  QuotaSeverity,
  QuotaSnapshot,
  QuotaTrend,
} from "@infrawrench/client-core";
/**
 * Capacity runway: declared resource usages against the limits that stop
 * them, with the projection. The arithmetic lives in client-core so the poller,
 * the CLI and both apps agree.
 */
export {
  alertableRunway,
  forecastAllowance,
  forecastRunway,
  formatRunwayAmount,
  formatRunwayDays,
  runwayStatus,
  sortRunwayRows,
  DEFAULT_ALLOWANCE_THRESHOLD,
  DEFAULT_RUNWAY_DAYS,
  RUNWAY_ALERT_LIMITS,
  RUNWAY_STATUSES,
  RUNWAY_STATUS_LABELS,
  RUNWAY_WINDOW_DAYS,
} from "@infrawrench/client-core";
export type {
  ResourceRunwayResponse,
  ResourceRunwayRow,
  RunwayCycle,
  RunwayForecast,
  RunwayListResponse,
  RunwayPoint,
  RunwayRow,
  RunwayStatus,
} from "@infrawrench/client-core";
export { RunwaySection } from "./quotas/RunwaySection.js";
export type { RunwaySectionProps } from "./quotas/RunwaySection.js";
export { RunwayChart } from "./capacity/RunwayChart.js";
export { ResourceRunwayPanel } from "./capacity/ResourceRunwayPanel.js";
export type { ResourceRunwayPanelProps } from "./capacity/ResourceRunwayPanel.js";
export { QuotasSection } from "./quotas/QuotasSection.js";
export { QuotasIcon } from "./components/icons/QuotasIcon.js";
export type { QuotasSectionProps } from "./quotas/QuotasSection.js";
export type { ExpirySectionProps } from "./expiry/ExpirySection.js";
export { ExpiryIcon } from "./components/icons/ExpiryIcon.js";

/**
 * Posture checks: the pure contract (finding computation, wire types,
 * settings helpers) lives in `@infrawrench/client-core` so mobile and the CLI
 * share one definition; re-exported here because web and desktop import it
 * from `ui`.
 */
export {
  computePostureFindings,
  dismissPostureFinding,
  fetchPosture,
  getPostureSettings,
  postureFindingKey,
  restorePostureFinding,
  updatePostureSettings,
  alertablePostureFindings,
  POSTURE_CATEGORY_LABELS,
  POSTURE_SEVERITIES,
  POSTURE_SEVERITY_LABELS,
} from "@infrawrench/client-core";
export type {
  DismissedPostureFinding,
  PostureCategory,
  PostureCheckRule,
  PostureCondition,
  PostureDismissal,
  PostureDismissInput,
  PostureFinding,
  PostureListResponse,
  PostureScanAccount,
  PostureScanInput,
  PostureScanPlugin,
  PostureScanResource,
  PostureScanResourceType,
  PostureSettings,
  PostureSettingsPatch,
  PostureSeverity,
} from "@infrawrench/client-core";
export { PostureSection } from "./posture/PostureSection.js";
export type { PostureSectionProps } from "./posture/PostureSection.js";
export {
  AccountLeakBanner,
  LeakedCredentialsSection,
} from "./leaked-secrets/LeakedCredentialsSection.js";
export type {
  LeakedCredentialsClient,
  LeakedCredentialsSectionProps,
} from "./leaked-secrets/LeakedCredentialsSection.js";

/**
 * Vulnerabilities: scanner-reported findings joined to what is running. The
 * contract and the join live in `@infrawrench/client-core` (mobile and the
 * CLI share them); re-exported here because web and desktop import from `ui`.
 */
export {
  dismissVulnerability,
  fetchVulnerabilities,
  filterVulnerabilityFindings,
  getVulnerabilitySettings,
  groupRunningByType,
  restoreVulnerability,
  updateVulnerabilitySettings,
  vulnerabilityDismissalKey,
  VULNERABILITY_SEVERITY_LABELS,
  VULNERABILITY_SEVERITY_ORDER,
} from "@infrawrench/client-core";
export type {
  DismissedVulnerabilityFinding,
  VulnerabilityDismissal,
  VulnerabilityDismissInput,
  VulnerabilityFilter,
  VulnerabilityFindingRow,
  VulnerabilityListResponse,
  VulnerabilityRunningRef,
  VulnerabilitySettings,
  VulnerabilitySettingsPatch,
  VulnerabilitySeverity,
  VulnerabilitySource,
} from "@infrawrench/client-core";
export { VulnerabilitiesSection } from "./vulnerabilities/VulnerabilitiesSection.js";
export type {
  VulnerabilitiesSectionProps,
  VulnerabilityDismissalTarget,
} from "./vulnerabilities/VulnerabilitiesSection.js";

/**
 * Compliance: evidence mapped to framework controls, per-control decisions,
 * evidence packs and their schedules. The contract and the status rule live
 * in `@infrawrench/client-core`; re-exported here because web and desktop
 * import from `ui`.
 */
export {
  COMPLIANCE_CONTROL_STATUS_LABELS,
  COMPLIANCE_PACK_CADENCES,
  EVIDENCE_STATUS_LABELS,
  complianceQuery,
  evidencePackFileName,
  validateComplianceControlSetting,
} from "@infrawrench/client-core";
export type {
  ComplianceControlRow,
  ComplianceControlSetting,
  ComplianceControlSettingInput,
  ComplianceControlStatus,
  ComplianceFrameworkSummary,
  CompliancePackCadence,
  CompliancePackSchedule,
  CompliancePackScheduleInput,
  CompliancePeriod,
  ComplianceStatusResponse,
  EvidenceSourceResult,
  EvidenceStatus,
} from "@infrawrench/client-core";
export { ComplianceSection } from "./compliance/ComplianceSection.js";
export type { ComplianceSectionProps } from "./compliance/ComplianceSection.js";
export type { ComplianceClient } from "./compliance/types.js";

/**
 * Cross-cloud access review: the principals inside the *customer's* clouds,
 * not Infrawrench's own team roles and not the credentials Infrawrench holds.
 * The pure contract lives in `@infrawrench/client-core`; re-exported here
 * because web and desktop import it from `ui`.
 */
export {
  computeAccessReview,
  collectAccessPrincipals,
  accessFindingKey,
  accessReviewToCsv,
  alertableAccessFindings,
  dismissAccessFinding,
  emptyAccessReview,
  fetchAccessReview,
  normalizeStaleDays,
  restoreAccessFinding,
  ACCESS_REVIEW_RULE_IDS,
  ACCESS_REVIEW_SEVERITIES,
  ACCESS_REVIEW_SEVERITY_LABELS,
  ACCESS_REVIEW_STALE_DAYS_MAX,
  ACCESS_REVIEW_STALE_DAYS_MIN,
  ACCESS_REVIEW_STALE_DAY_OPTIONS,
  DEFAULT_ACCESS_REVIEW_STALE_DAYS,
  PRINCIPAL_ROLE_LABELS,
} from "@infrawrench/client-core";
export type {
  AccessFinding,
  AccessPrincipal,
  AccessReviewDismissal,
  AccessReviewDismissInput,
  AccessReviewResponse,
  AccessReviewRuleId,
  AccessReviewSeverity,
  AccessScanAccount,
  AccessScanInput,
  AccessScanPlugin,
  AccessScanResource,
  AccessScanResourceType,
  DismissedAccessFinding,
  PrincipalActivity,
  PrincipalRole,
  PrincipalRoleDeclaration,
} from "@infrawrench/client-core";
export { AccessReviewSection } from "./access-review/AccessReviewSection.js";
export type { AccessReviewSectionProps } from "./access-review/AccessReviewSection.js";
/**
 * Quantum readiness: the shared panel and the client a host hands it. The
 * wire types and the pure inventory come from `@infrawrench/client-core`.
 */
export { CryptoPanel } from "./crypto/CryptoPanel.js";
export type { CryptoPanelProps } from "./crypto/CryptoPanel.js";
export type {
  CryptoClient,
  CryptoEndpointsClient,
  CryptoResourceRef,
  CryptoSettingsClient,
} from "./crypto/client.js";
export { GitHubRepositoriesSection } from "./crypto/GitHubRepositoriesSection.js";
export type {
  CryptoCodeClient,
  GitHubRepositoriesSectionProps,
} from "./crypto/GitHubRepositoriesSection.js";
export { PostureIcon } from "./components/icons/PostureIcon.js";
export { QuantumIcon } from "./components/icons/QuantumIcon.js";
export { VulnerabilitiesIcon } from "./components/icons/VulnerabilitiesIcon.js";
export { ComplianceIcon } from "./components/icons/ComplianceIcon.js";
export { AccessReviewIcon } from "./components/icons/AccessReviewIcon.js";
export { JitAccessIcon } from "./components/icons/JitAccessIcon.js";
export { OffboardingIcon } from "./components/icons/OffboardingIcon.js";
export { OffboardingPanel } from "./offboarding/OffboardingPanel.js";
export type { OffboardingClient, OffboardingPanelProps } from "./offboarding/OffboardingPanel.js";

/**
 * Just-in-time access: time-boxed provider roles under admin-written
 * policies. The contract lives in `@infrawrench/client-core`; re-exported here
 * because web and desktop import it from `ui`.
 */
export { JitAccessPanel } from "./jit-access/JitAccessPanel.js";
export type { JitAccessPanelProps } from "./jit-access/JitAccessPanel.js";
export {
  JIT_LIMITS,
  JIT_REQUEST_STATUSES,
  jitCanDecide,
  jitExtensionHeadroom,
  jitIsApprover,
  jitMayRequest,
  jitStatusLabel,
} from "@infrawrench/client-core";
export type {
  JitAccessAccount,
  JitAccessRequest,
  JitGrantIssue,
  JitPolicy,
  JitPolicyInput,
  JitPolicyTarget,
  JitRequestStatus,
} from "@infrawrench/client-core";

/**
 * Backup coverage: the pure contract (coverage computation, wire types,
 * policy validation) lives in `@infrawrench/client-core` for the same reason
 * posture's does; re-exported here because web and desktop import it from
 * `ui`.
 */
export {
  computeBackupCoverage,
  createBackupPolicy,
  deleteBackupPolicy,
  fetchBackupCoverage,
  fetchBackupPolicies,
  formatHours,
  riskyBackupFindings,
  updateBackupPolicy,
  validateBackupPolicyInput,
  BACKUP_FINDING_KIND_LABELS,
  BACKUP_POLICY_LIMITS,
  BACKUP_SEVERITIES,
  BACKUP_SEVERITY_LABELS,
} from "@infrawrench/client-core";
export type {
  BackupCoverageResponse,
  BackupCoverageRow,
  BackupCoverageSummary,
  BackupFinding,
  BackupFindingKind,
  BackupPolicy,
  BackupPolicyDeclaration,
  BackupPolicyInput,
  BackupProtectionState,
  BackupRoleDeclaration,
  BackupScanInput,
  BackupSeverity,
} from "@infrawrench/client-core";
export { BackupsSection } from "./backups/BackupsSection.js";
export type { BackupsSectionProps } from "./backups/BackupsSection.js";
export { BackupsIcon } from "./components/icons/BackupsIcon.js";
// The wallboard. Its status rule and rotation arithmetic come from client-core
// like every other section's; only the section and its icon live here.
export {
  WALLBOARD_LIMITS,
  clampWallboardSeconds,
  formatWallDuration,
  rotationIndex,
  wallboardStatus,
  type WallboardResponse,
  type WallboardStatus,
  type WallboardTile,
} from "@infrawrench/client-core";
export { WallboardSection } from "./wallboard/WallboardSection.js";
export type { WallboardSectionProps } from "./wallboard/WallboardSection.js";
export { WallboardIcon } from "./components/icons/WallboardIcon.js";
// The operations calendar. Its wire types come from client-core like every
// other section's; only the section and its icon live here.
export {
  CALENDAR_EVENT_KINDS,
  CALENDAR_MAX_WINDOW_DAYS,
  buildIcsCalendar,
  calendarDayKey,
  calendarMonthGrid,
  groupCalendarEventsByDay,
  parseCalendarKinds,
  type CalendarEvent,
  type CalendarEventKind,
  type CalendarEventSeverity,
  type CalendarResponse,
  type CalendarSubscription,
  type CalendarSubscriptionInput,
} from "@infrawrench/client-core";
export { CalendarSection } from "./calendar/CalendarSection.js";
export type { CalendarSectionProps, CalendarRange } from "./calendar/CalendarSection.js";
export { CalendarIcon } from "./components/icons/CalendarIcon.js";
// Runbooks. Types and validation come from client-core like every other
// section's; only the section and its icon live here.
export {
  RUNBOOK_LIMITS,
  isSafeRunbookUrl,
  nextPendingStep,
  runbookMatchesResource,
  runbookProgress,
  validateRunbookInput,
  type Runbook,
  type RunbookInput,
  type RunbookRun,
  type RunbookRunStep,
  type RunbookStep,
  type RunbookStepInput,
  type RunbookStepKind,
  type RunbookStepStatus,
} from "@infrawrench/client-core";
export { RunbooksSection } from "./runbooks/RunbooksSection.js";
export type { RunbooksSectionProps } from "./runbooks/RunbooksSection.js";
export { RunbookIcon } from "./components/icons/RunbookIcon.js";
// Restore drills: the Backups screen's fourth tab. Types and the standing
// rule come from client-core like every other section's.
export {
  DRILL_OUTCOMES,
  RESTORE_DRILL_LIMITS,
  drillStanding,
  formatRto,
  isEvidenceOfRecovery,
  summarizeDrills,
  validateRestoreDrill,
  type DrillCoverageRow,
  type DrillOutcome,
  type DrillStanding,
  type DrillSummary,
  type RestoreDrill,
  type RestoreDrillInput,
} from "@infrawrench/client-core";
export type { DrillCoverage } from "./backups/BackupsSection.js";
// Query monitors. Types, validation and the read-only SQL guard come from
// client-core like every other section's; only the section and icon live here.
export {
  QUERY_MONITOR_LIMITS,
  QUERY_MONITOR_OPERATOR_LABELS,
  describeQueryMonitor,
  monitorSqlProblem,
  validateQueryMonitor,
  type QueryMonitor,
  type QueryMonitorInput,
  type QueryMonitorMode,
  type QueryMonitorOperator,
  type QueryMonitorState,
  type QueryMonitorTargetAccount,
  type QueryMonitorTargetResource,
} from "@infrawrench/client-core";
export { QueryMonitorsSection } from "./query-monitors/QueryMonitorsSection.js";
export type {
  QueryMonitorsSectionProps,
  QueryMonitorTestResult,
} from "./query-monitors/QueryMonitorsSection.js";
export { QueryMonitorIcon } from "./components/icons/QueryMonitorIcon.js";
// The carbon estimate. Coefficients and arithmetic come from client-core;
// only the section lives here.
export {
  CARBON_LIMITS,
  CARBON_UNESTIMATED_LABELS,
  estimateCarbon,
  formatCo2e,
  formatMonthlyCo2e,
  formatMonthlyCo2eDelta,
  gridIntensityFor,
  type CarbonEstimate,
  type CarbonFootprint,
  type CarbonRow,
  type CarbonUnestimatedReason,
  type ResourceCarbonEstimate,
} from "@infrawrench/client-core";
export { CarbonSection } from "./carbon/CarbonSection.js";
export { CarbonEstimateChip } from "./components/CarbonEstimateChip.js";
export type { CarbonEstimateChipProps } from "./components/CarbonEstimateChip.js";
export type { CarbonSectionProps } from "./carbon/CarbonSection.js";
export {
  DNS_CLASSIFICATION_LABELS,
  computeDnsInventory,
  danglingDnsRecords,
  normalizeDnsHost,
} from "@infrawrench/client-core";
export type {
  DnsInventoryResponse,
  DnsRecordEntry,
  DnsRecordTarget,
  DnsScanAccount,
  DnsScanInput,
  DnsScanPlugin,
  DnsScanResource,
  DnsScanResourceType,
  DnsSkippedNamespace,
  DnsTargetClassification,
  DnsZoneEntry,
} from "@infrawrench/client-core";
export { DnsSection } from "./dns/DnsSection.js";
export type { DnsSectionProps } from "./dns/DnsSection.js";
export { DomainsIcon } from "./components/icons/DomainsIcon.js";

/**
 * Environment diff: two accounts' inventories compared. The comparison is
 * pure and lives in `@infrawrench/client-core` (a second caller of the
 * change-timeline differ), so the CLI runs the identical computation over its
 * own workspace; re-exported here because web and desktop import it from `ui`.
 */
export {
  computeEnvironmentDiff,
  fetchEnvironmentDiff,
  environmentDiffSearchParams,
  environmentTokens,
  isIdentityChange,
  normalizeEnvironmentName,
  EnvironmentDiffPluginMismatchError,
  ENVIRONMENT_NAME_TOKENS,
} from "@infrawrench/client-core";
export type {
  EnvironmentDiffInput,
  EnvironmentDiffRequest,
  EnvironmentDiffResource,
  EnvironmentDiffSide,
} from "@infrawrench/client-core";
export { EnvironmentDiffSection } from "./environment-diff/EnvironmentDiffSection.js";
export type { EnvironmentDiffSectionProps } from "./environment-diff/EnvironmentDiffSection.js";
export type {
  EnvironmentDiffAccount,
  EnvironmentDiffClient,
  EnvironmentDiffEntry,
  EnvironmentDiffFieldChange,
  EnvironmentDiffQuery,
  EnvironmentDiffResourceRef,
  EnvironmentDiffResourceTarget,
  EnvironmentDiffResponse,
  EnvironmentDiffSideSummary,
  EnvironmentDiffStatus,
  EnvironmentDiffTotals,
  EnvironmentDiffTypeSummary,
  EnvironmentDiffUnavailableType,
} from "./environment-diff/types.js";
export { EnvironmentDiffIcon } from "./components/icons/EnvironmentDiffIcon.js";
export { FanoutIcon } from "./components/icons/FanoutIcon.js";
export { MetricAlertIcon } from "./components/icons/MetricAlertIcon.js";
export { ProbesIcon } from "./components/icons/ProbesIcon.js";
export { HeartbeatsIcon } from "./components/icons/HeartbeatsIcon.js";
export { EnvFilesIcon } from "./components/icons/EnvFilesIcon.js";
export { StatusPagesIcon } from "./components/icons/StatusPagesIcon.js";
export { IncidentsIcon } from "./components/icons/IncidentsIcon.js";
export { SlosIcon } from "./components/icons/SlosIcon.js";
export { ServicesIcon } from "./components/icons/ServicesIcon.js";
export { DeliveryIcon } from "./components/icons/DeliveryIcon.js";
export { CiIcon } from "./components/icons/CiIcon.js";
export { GitIcon } from "./components/icons/GitIcon.js";
export {
  notifyGitForgeNamespaceChanged,
  useGitForgeLinkFrom,
  type GitForgeLink,
} from "./git/forge-link.js";
export { EnvironmentsIcon } from "./components/icons/EnvironmentsIcon.js";
export { ToolsIcon } from "./components/icons/ToolsIcon.js";

/**
 * SSH host-key trust handshake. Shared with mobile through client-core because
 * all three hosts have to agree on the payload the proxy and the HTTP routes
 * send, and on how the trust POST is shaped.
 */
export {
  isHostKeyTrustResponse,
  trustPayloadFromFrame,
  hostKeyTrustRequestBody,
  hostKeyLabel,
  type HostKeyTrustPayload,
} from "@infrawrench/client-core";

/**
 * Personal-account contract. The definitions live in `@infrawrench/client-core`
 * so mobile can share them; re-exported here because the web and desktop apps
 * depend on `@infrawrench/ui`, not on client-core directly.
 */
export {
  isSeatLimitResponse,
  SeatLimitReachedClientError,
  PlanRequiredClientError,
  type SeatLimitPayload,
  isGithubPermissionRequiredResponse,
  GithubPermissionRequiredClientError,
  type GithubPermissionRequiredPayload,
} from "@infrawrench/client-core";

export {
  formatProvider,
  formatAuthMethod,
  describeUserAgent,
  REAUTHENTICATION_REQUIRED,
  TRANSFER_OWNERSHIP_REQUIRED,
  isReauthenticationRequired,
  ownershipTransferRequired,
  type Profile,
  type ProfileIdentity,
  type AuthFactor,
  type TotpEnrollment,
  type PendingEmailChange,
  type UserSession,
  type OrganizationRef,
  type OwnershipBlocker,
  type AccountDeletionPreview,
} from "@infrawrench/client-core";

export * from "./cost/index.js";
// Cost reports: the named, saved form of a cost graph. Separate barrel from
// `cost/` because the panel is its own org-level page, but it renders the very
// same CostGraphCard/CostGraphConfigModal a dashboard cost card uses.
export * from "./cost-reports/index.js";
export * from "./resource-reports/index.js";
export * from "./cost-canvases/index.js";
export * from "./k8s-efficiency/index.js";
// Saved network flow reports, on the Costs page's Network tab.
export * from "./network-flow-reports/index.js";
// Saved commitment reports, on the Costs page's Commitments tab.
export * from "./commitment-reports/index.js";
// Scheduled delivery and PDF export: the schedule list/editor shared by cost
// reports and dashboards, and the dashboard header's export actions.
export * from "./delivery/index.js";
export * from "./invoices/index.js";

// Org/user settings: shared sections rendered by the web settings routes and
// the desktop cloud-mode settings tab (see settings/host.tsx for the contract).
export * from "./settings/index.js";
// Session-recording playback. The player is here rather than in a host app
// because both web and desktop render it; the terminal it writes into is
// injected, which is what keeps this package free of an xterm dependency.
export { RecordingPlayer } from "./session-recordings/RecordingPlayer.js";
export type { PlaybackTerminal, MountPlaybackTerminal } from "./session-recordings/terminal.js";
export * from "./metric-alerts/index.js";
export * from "./probes/index.js";
export * from "./heartbeats/index.js";
export * from "./env-files/index.js";
export * from "./incidents/index.js";
export * from "./slos/index.js";
export * from "./services/index.js";
export * from "./dora/index.js";
export * from "./ci/index.js";
export * from "./environments/index.js";
export * from "./savings/index.js";
// Issue filing (Jira and Linear): the tracker-aware provider a host mounts
// once, and the button any findings row drops in. See issue-filing/host.tsx
// for the batching contract; the Jira-named exports are compatibility
// re-exports over the same components.
export * from "./issue-filing/index.js";
export * from "./logs/index.js";
export { SleepSchedulesSection } from "./schedules/SleepSchedulesSection.js";
export type { SleepSchedulesSectionProps } from "./schedules/SleepSchedulesSection.js";
export { ScheduleEditorModal } from "./schedules/ScheduleEditorModal.js";
export type {
  ScheduleEditorModalProps,
  ScheduleEditorTarget,
} from "./schedules/ScheduleEditorModal.js";
export { ResourceSchedulePanel } from "./schedules/ResourceSchedulePanel.js";
export type { ResourceSchedulePanelProps } from "./schedules/ResourceSchedulePanel.js";
export type {
  SchedulesClient,
  SleepSchedule,
  SleepScheduleCreate,
  SleepScheduleListResponse,
  SleepSchedulePatch,
  SchedulePreview,
  SchedulePreviewRequest,
} from "./schedules/types.js";
export { LeaseEditorModal } from "./leases/LeaseEditorModal.js";
export type { LeaseEditorModalProps, LeaseEditorTarget } from "./leases/LeaseEditorModal.js";
export { ResourceLeasePanel } from "./leases/ResourceLeasePanel.js";
export type { ResourceLeasePanelProps } from "./leases/ResourceLeasePanel.js";
export type {
  LeasesClient,
  LeaseStatus,
  ResourceLease,
  ResourceLeaseCreate,
  ResourceLeaseListResponse,
  ResourceLeasePatch,
} from "./leases/types.js";
export { ResourceOwnershipPanel } from "./ownership/ResourceOwnershipPanel.js";
export type { ResourceOwnershipPanelProps } from "./ownership/ResourceOwnershipPanel.js";
// Named rather than `export *`, for the reason spelled out below the cost
// block: the dts bundler drops `export *` type re-exports whose names also
// reach the declaration graph from client-core by another path.
export type {
  OwnershipCandidate,
  OwnershipClient,
  ResourceOwnership,
  ResourceOwnershipListResponse,
  ResourceOwnershipPatch,
} from "./ownership/types.js";
export { BlastRadiusPanel } from "./blast-radius/BlastRadiusPanel.js";
export { BlastRadiusSummary } from "./blast-radius/BlastRadiusSummary.js";
export { useBlastRadius } from "./blast-radius/useBlastRadius.js";
export type { BlastRadiusState } from "./blast-radius/useBlastRadius.js";
// Named, per the dts-bundler note above the ownership block.
export type {
  BlastRadiusClient,
  BlastRadiusDependant,
  BlastRadiusFlowPeer,
  BlastRadiusGap,
  BlastRadiusReference,
  BlastRadiusReferenceKind,
  BlastRadiusReport,
  BlastRadiusSeverity,
  OpenBlastRadiusResource,
} from "./blast-radius/types.js";
export { StatusPagesPanel } from "./status-pages/StatusPagesPanel.js";
export type { StatusPagesPanelProps } from "./status-pages/StatusPagesPanel.js";
export { StatusPageEditorModal } from "./status-pages/StatusPageEditorModal.js";
export type { StatusPageEditorModalProps } from "./status-pages/StatusPageEditorModal.js";
export { PublicStatusPageView } from "./status-pages/PublicStatusPageView.js";
export type { PublicStatusPageViewProps } from "./status-pages/PublicStatusPageView.js";
export type {
  StatusPage,
  StatusPageComponent,
  StatusPageComponentInput,
  StatusPageCreate,
  StatusPageListResponse,
  StatusPagePatch,
  StatusPagesClient,
  PublicStatusPage,
} from "./status-pages/types.js";

// Named re-exports of cost/custom-graph wire types. The tsdown (tsgo) dts
// bundler drops some `export *` type re-exports when the same name also
// appears as an import into the declaration graph from client-core under
// another path: desktop/web then fail to resolve them from `@infrawrench/ui`.
export type {
  CostAccountStatus,
  CostAlert,
  CostAlertEvent,
  CostAlertInput,
  CostAnomalySettings,
  CostAnomalySettingsView,
  CostChangeCadence,
  CostChangeDirection,
  CostDimensionOption,
  CustomGraphWidgetConfig,
} from "@infrawrench/client-core";

// Named rather than `export *`: the change-timeline wire types are already
// re-exported above straight from client-core, and a star would redeclare them.
export {
  ChangesPanel,
  ChangeKindBadge,
  ChangeDiffList,
  RevertChangeButton,
  RevertChangeDialog,
  localRevertRefusal,
  ResourceFieldDiffList,
  type ChangesPanelProps,
  type ChangesClient,
  type ChangeRevertClient,
  type ChangeFeedQuery,
  type ChangeFeedPage,
  type ChangeFeedAccount,
  type RevertChangeButtonProps,
  type RevertChangeDialogProps,
  type RevertPlan,
  type RevertFieldPlan,
  type RevertFieldStatus,
  type RevertPreviewResponse,
  type RevertApplyResponse,
} from "./changes/index.js";

// IaC reconciliation: panel + host contract. Named for the same reason as the
// change timeline: the wire types come straight from client-core above, and a
// star export would redeclare them.
export {
  IacPanel,
  IacImportPlanModal,
  ManagedByAnnotation,
  type IacPanelProps,
  type IacImportPlanModalProps,
  type ManagedByAnnotationProps,
  type IacClient,
  type IacAccountOption,
  type IacStateUpload,
} from "./iac/index.js";

// Moment view ("what changed around 03:14?"): panel + host contract. The
// wire types and pure timeline logic come straight from client-core, named
// for the same redeclaration reason as the changes block above.
export { MomentPanel, type MomentPanelProps, type MomentClient } from "./moment/index.js";
export {
  buildMomentTimeline,
  describeIncidentBadge,
  momentSearchParams,
  MOMENT_FEED_LABELS,
  MOMENT_WINDOW_PRESETS,
  DEFAULT_MOMENT_WINDOW_MINUTES,
  type MomentEvent,
  type MomentEventLink,
  type MomentFeedId,
  type MomentFeedStatus,
  type MomentIncidentSpan,
  type MomentRequest,
  type MomentResponse,
  type MomentSeverity,
  type MomentTimelineItem,
} from "@infrawrench/client-core";

export {
  ProviderIncidentBanner,
  ProviderIncidentChangesSection,
  type ProviderIncidentBannerProps,
  type ProviderIncidentChangesSectionProps,
  type StatusIncidentsClient,
  type OrgStatusIncident,
  type OrgStatusIncidentsResponse,
  type ProviderIncidentImpact,
  type ProviderIncidentResourceSample,
  type ProviderIncidentState,
} from "./status/index.js";

export * from "./custom-graphs/index.js";

export * from "./chat/index.js";

export { getStoredLocale, setStoredLocale } from "./i18n/locale-preference.js";
export { useDataString } from "./i18n/data-strings.js";

// Remote Linux applications: the launcher for a host, and one window's canvas.
export {
  AppLauncherPanel,
  AppWindowViewer,
  HostSetupPanel,
  SessionAudio,
  acquireSessionAudio,
  useHostSetup,
  type AppLauncherPanelProps,
  type AppWindowViewerProps,
  type AudioContextLike,
  type HostSetupPanelProps,
  type HostSetupState,
  type HostSetupTransport,
} from "./apps/index.js";
export { useStableGT } from "./i18n/stable-gt.js";
export {
  SshInstallModal,
  SshInstallConnectionFields,
  SshInstallKeyField,
} from "./components/detail/SshInstallModal.js";

/** Price catalog: published list prices, searchable and comparable across providers. */
export { PriceCatalogPanel } from "./price-catalog/PriceCatalogPanel.js";
export type {
  PriceCatalogAccount,
  PriceCatalogClient,
  PriceCatalogEstimateTarget,
  PriceCatalogPanelProps,
} from "./price-catalog/PriceCatalogPanel.js";
export { PriceCatalogIcon } from "./components/icons/PriceCatalogIcon.js";
export {
  LiveUpdatesProvider,
  useLiveRefresh,
  useLiveRefreshEach,
  useLiveWatcher,
  watchLive,
  type LiveRefreshOptions,
} from "./live/index.js";

/** Migration estimates: what a service or a set of resources would cost on another provider. */
export * from "./migration-estimates/index.js";

/** Hosting: projects, environments and the deploy canvas. */
export * from "./hosting/index.js";
