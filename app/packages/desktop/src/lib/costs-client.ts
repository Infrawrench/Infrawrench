import type {
  BudgetInput,
  BusinessMetricImporterInput,
  BusinessMetricImportPreviewRequest,
  BusinessMetricImportRunRequest,
  BusinessMetricSourceOptionsRequest,
  BusinessMetricInput,
  BusinessMetricValueInput,
  BusinessMetricForecastValueInput,
  CostAlertInput,
  CostAnomalySettings,
  CostsClient,
  CostsPanelDashboard,
  SavedCostFilterInput,
  CostScenarioModelInput,
} from "@infrawrench/ui/cost";
import type {
  CostAnomalyFeedbackInput,
  CostAnomalySuppressionInput,
  CostReportInput,
} from "@infrawrench/client-core";
import {
  acknowledgeCloudCostAnomaly,
  createCloudCostReport,
  annotateCloudBudgetAlert,
  listCloudBudgetAlertEvents,
  createCloudBudget,
  createCloudCostAlert,
  createCloudWidget,
  deleteCloudBudget,
  deleteCloudCostAlert,
  deleteCloudWidget,
  listCloudBudgets,
  listCloudCostAlertEvents,
  listCloudCostAlerts,
  listCloudCostAnomalies,
  loadCloudAnomalySettings,
  loadCloudBillingRules,
  loadCloudShowback,
  loadCloudCommitments,
  loadCloudNetworkFlows,
  saveCloudNetworkFlowSettings,
  loadCloudKubernetesNetwork,
  saveCloudKubernetesNetworkSettings,
  loadCloudEfficiencyAlerts,
  loadCloudEfficiencySettings,
  saveCloudEfficiencySettings,
  loadCloudCreditBurndown,
  loadCloudTagCompliance,
  loadCloudUntaggedSpend,
  saveCloudAnomalySettings,
  submitCloudAnomalyFeedback,
  clearCloudAnomalyFeedback,
  listCloudAnomalySuppressions,
  createCloudAnomalySuppression,
  updateCloudAnomalySuppression,
  deleteCloudAnomalySuppression,
  loadCloudAnomalySensitivity,
  loadCloudAnomalyPrecision,
  listCloudCostCentresForCosts,
  updateCloudBudget,
  updateCloudCostAlert,
  deleteCloudSavedCostFilter,
  listCloudSavedCostFilterReferents,
  createCloudCostScenarioModel,
  updateCloudCostScenarioModel,
  deleteCloudCostScenarioModel,
  listCloudCostScenarioReferents,
  updateCloudSavedCostFilter,
  createCloudBusinessMetric,
  deleteCloudBusinessMetric,
  deleteCloudBusinessMetricImporter,
  getCloudBusinessMetricImporter,
  listCloudBusinessMetricImportRuns,
  listCloudBusinessMetricSourceOptions,
  listCloudBusinessMetricSources,
  previewCloudBusinessMetricImport,
  runCloudBusinessMetricImporter,
  saveCloudBusinessMetricImporter,
  listCloudBusinessMetricValues,
  updateCloudBusinessMetric,
  writeCloudBusinessMetricValues,
  annotateCloudSavingsEvent,
  createCloudSavingsEvent,
  deleteCloudSavingsEvent,
  saveCloudSavingsSettings,
  searchCloudSavingsResources,
  deleteCloudBusinessMetricForecastValues,
  listCloudBusinessMetricForecastValues,
  writeCloudBusinessMetricForecastValues,
  updateCloudSavingsEvent,
} from "./cloud-costs";
import type { CostCentre } from "@infrawrench/client-core";
import { invoke } from "./invoke";
import { listCloudDashboards } from "./cloud-dashboards";
import { createDesktopCostApi, requireCloudOrgId as requireOrgId } from "./cost-api";

/**
 * The full Costs panel client: the shared read calls plus budget CRUD, the
 * anomaly and alert surfaces, and the management half of saved filters,
 * scenario models and business metrics.
 *
 * The reads come from {@link createDesktopCostApi} rather than being restated
 * here, so the Costs panel, the Cost reports page and the dashboard's cost
 * cards cannot drift apart: the mirror of web's `createWebCostsClient`.
 */
export function createDesktopCostsClient(): CostsClient {
  return {
    ...createDesktopCostApi(),
    // Saved filters get the full editor on desktop for the same reason the
    // anomaly tuning does: the Costs panel is the same shared component, and
    // the filters are org-level cloud state either way.
    updateSavedFilter: (savedFilterId: string, input: SavedCostFilterInput) =>
      updateCloudSavedCostFilter(requireOrgId(), savedFilterId, input),
    deleteSavedFilter: (savedFilterId: string) =>
      deleteCloudSavedCostFilter(requireOrgId(), savedFilterId),
    getSavedFilterReferents: (savedFilterId: string) =>
      listCloudSavedCostFilterReferents(requireOrgId(), savedFilterId),
    // Scenario models get the full editor on desktop, like saved filters: the
    // Costs panel is the same shared component in both hosts, and a model is
    // org-level cloud state either way.
    createScenarioModel: (input: CostScenarioModelInput) =>
      createCloudCostScenarioModel(requireOrgId(), input),
    updateScenarioModel: (modelId: string, input: CostScenarioModelInput) =>
      updateCloudCostScenarioModel(requireOrgId(), modelId, input),
    deleteScenarioModel: (modelId: string) => deleteCloudCostScenarioModel(requireOrgId(), modelId),
    getScenarioModelReferents: (modelId: string) =>
      listCloudCostScenarioReferents(requireOrgId(), modelId),
    // Business metrics get the full editor on desktop, like saved filters and
    // anomaly tuning: the Costs panel is the same shared component in both
    // hosts, and a metric is org-level cloud state either way.
    createBusinessMetric: (input: BusinessMetricInput) =>
      createCloudBusinessMetric(requireOrgId(), input),
    updateBusinessMetric: (metricId: string, input: BusinessMetricInput) =>
      updateCloudBusinessMetric(requireOrgId(), metricId, input),
    deleteBusinessMetric: (metricId: string) => deleteCloudBusinessMetric(requireOrgId(), metricId),
    listBusinessMetricValues: (metricId: string, limit?: number) =>
      listCloudBusinessMetricValues(requireOrgId(), metricId, limit),
    writeBusinessMetricValues: (metricId: string, values: BusinessMetricValueInput[]) =>
      writeCloudBusinessMetricValues(requireOrgId(), metricId, values),
    listBusinessMetricForecastValues: (metricId: string) =>
      listCloudBusinessMetricForecastValues(requireOrgId(), metricId),
    writeBusinessMetricForecastValues: (
      metricId: string,
      values: BusinessMetricForecastValueInput[],
    ) => writeCloudBusinessMetricForecastValues(requireOrgId(), metricId, values),
    deleteBusinessMetricForecastValues: (metricId: string, range: { from?: string; to?: string }) =>
      deleteCloudBusinessMetricForecastValues(requireOrgId(), metricId, range),
    // Importers run in the cloud; the desktop configures them exactly as web does.
    listBusinessMetricSources: () => listCloudBusinessMetricSources(requireOrgId()),
    listBusinessMetricSourceOptions: (request: BusinessMetricSourceOptionsRequest) =>
      listCloudBusinessMetricSourceOptions(requireOrgId(), request),
    previewBusinessMetricImport: (request: BusinessMetricImportPreviewRequest) =>
      previewCloudBusinessMetricImport(requireOrgId(), request),
    getBusinessMetricImporter: (metricId: string) =>
      getCloudBusinessMetricImporter(requireOrgId(), metricId),
    saveBusinessMetricImporter: (metricId: string, input: BusinessMetricImporterInput) =>
      saveCloudBusinessMetricImporter(requireOrgId(), metricId, input),
    deleteBusinessMetricImporter: (metricId: string) =>
      deleteCloudBusinessMetricImporter(requireOrgId(), metricId),
    runBusinessMetricImporter: (metricId: string, request?: BusinessMetricImportRunRequest) =>
      runCloudBusinessMetricImporter(requireOrgId(), metricId, request),
    listBusinessMetricImportRuns: (metricId: string, limit?: number) =>
      listCloudBusinessMetricImportRuns(requireOrgId(), metricId, limit),
    listBudgets: () => listCloudBudgets(requireOrgId()),
    listAnomalies: (days?: number) => listCloudCostAnomalies(requireOrgId(), days),
    // An anomaly breakdown's "Save as cost report": the same cloud write the
    // reports panel makes.
    createCostReport: (input: CostReportInput) => createCloudCostReport(requireOrgId(), input),
    // Explaining a finding is org-level cloud state like the tuning below it,
    // so desktop gets the composer too rather than a list it can only read.
    acknowledgeAnomaly: (anomalyId: string, explanation: string) =>
      acknowledgeCloudCostAnomaly(requireOrgId(), anomalyId, explanation),
    // Budget alert notes: org-level cloud state like the anomaly composer
    // above, so desktop writes them too.
    listBudgetAlertEvents: (budgetId: string) =>
      listCloudBudgetAlertEvents(requireOrgId(), budgetId),
    annotateBudgetAlert: (budgetId: string, eventId: string, note: string) =>
      annotateCloudBudgetAlert(requireOrgId(), budgetId, eventId, note),
    // Desktop gets the tuning editor too: the Costs panel is the same
    // component in both hosts, and the settings are org-level cloud state
    // either way; leaving it out would make the desktop panel quietly less
    // capable than the web one for no reason a user could work out.
    getAnomalySettings: () => loadCloudAnomalySettings(requireOrgId()),
    updateAnomalySettings: (settings: CostAnomalySettings) =>
      saveCloudAnomalySettings(requireOrgId(), settings),
    // Anomaly feedback and suppressions: org-level cloud state like the
    // tuning above, so desktop gets the same verdicts, list and editor.
    submitAnomalyFeedback: (anomalyId: string, input: CostAnomalyFeedbackInput) =>
      submitCloudAnomalyFeedback(requireOrgId(), anomalyId, input),
    clearAnomalyFeedback: (anomalyId: string) =>
      clearCloudAnomalyFeedback(requireOrgId(), anomalyId),
    listAnomalySuppressions: () => listCloudAnomalySuppressions(requireOrgId()),
    createAnomalySuppression: (input: CostAnomalySuppressionInput) =>
      createCloudAnomalySuppression(requireOrgId(), input),
    updateAnomalySuppression: (suppressionId: string, input: CostAnomalySuppressionInput) =>
      updateCloudAnomalySuppression(requireOrgId(), suppressionId, input),
    deleteAnomalySuppression: (suppressionId: string) =>
      deleteCloudAnomalySuppression(requireOrgId(), suppressionId),
    getAnomalySensitivity: () => loadCloudAnomalySensitivity(requireOrgId()),
    getAnomalyPrecision: (months?: number) => loadCloudAnomalyPrecision(requireOrgId(), months),
    listCostCentres: () => listCloudCostCentresForCosts(requireOrgId()),
    // Change-based cost alerts are org-level cloud state like anomaly
    // settings, so desktop wires the full editing surface too.
    listCostAlerts: () => listCloudCostAlerts(requireOrgId()),
    listCostAlertEvents: (options?: { alertId?: string; limit?: number }) =>
      listCloudCostAlertEvents(requireOrgId(), options),
    createCostAlert: (input: CostAlertInput) => createCloudCostAlert(requireOrgId(), input),
    updateCostAlert: (alertId: string, input: CostAlertInput) =>
      updateCloudCostAlert(requireOrgId(), alertId, input),
    deleteCostAlert: (alertId: string) => deleteCloudCostAlert(requireOrgId(), alertId),
    listDashboards: async (): Promise<CostsPanelDashboard[]> => {
      const rows = await listCloudDashboards(requireOrgId());
      return rows.map((d) => ({ id: d.id, name: d.name }));
    },
    createBudget: (input: BudgetInput) => createCloudBudget(requireOrgId(), input),
    updateBudget: (budgetId: string, input: BudgetInput) =>
      updateCloudBudget(requireOrgId(), budgetId, input),
    deleteBudget: (budgetId: string) => deleteCloudBudget(requireOrgId(), budgetId),
    addBudgetToDashboard: async (dashboardId: string, budgetId: string, title: string) => {
      await createCloudWidget(requireOrgId(), {
        dashboardId,
        kind: "budget",
        title,
        config: { version: 1, budgetId },
      });
    },
    removeBudgetPlacement: (widgetId: string) => deleteCloudWidget(requireOrgId(), widgetId),
    // The tag governance section is read-only in the shared panel, so desktop
    // wires all three reads; policy and rule editing stays in web org settings.
    getTagCompliance: async () => loadCloudTagCompliance(requireOrgId()),
    getUntaggedSpend: async (from?: string, to?: string) =>
      loadCloudUntaggedSpend(requireOrgId(), from, to),
    getShowback: async (from?: string, to?: string) => loadCloudShowback(requireOrgId(), from, to),
    // Read-only here for the same reason the tag rules are: the panel only
    // needs to know whether any rule is in force. Editing stays in Settings →
    // Billing Rules, behind `org:settings:write`.
    // The advisory effect handles a rejected promise. In local mode
    // requireOrgId throws before a request can return that promise.
    listBillingRules: async () => loadCloudBillingRules(requireOrgId()),
    getCreditBurndown: () => loadCloudCreditBurndown(requireOrgId()),
    getCommitments: () => loadCloudCommitments(requireOrgId()),
    // Network costs, mirroring web: the server enforces `org:settings:write`
    // for the switch and `costs:write` for a cluster's billed source, and a
    // viewer's 403 surfaces as the control's error.
    getNetworkFlows: (options) => loadCloudNetworkFlows(requireOrgId(), options),
    updateNetworkFlowSettings: (settings) => saveCloudNetworkFlowSettings(requireOrgId(), settings),
    getKubernetesNetwork: (accountId, options) =>
      loadCloudKubernetesNetwork(requireOrgId(), accountId, options),
    updateKubernetesNetworkSettings: (accountId, settings) =>
      saveCloudKubernetesNetworkSettings(requireOrgId(), accountId, settings),
    listEfficiencyAlerts: (options) => loadCloudEfficiencyAlerts(requireOrgId(), options ?? {}),
    getEfficiencyAlertSettings: () => loadCloudEfficiencySettings(requireOrgId()),
    updateEfficiencyAlertSettings: (settings) =>
      saveCloudEfficiencySettings(requireOrgId(), settings),
    // Realized savings management: org-level cloud state like the rest, so
    // desktop wires the full surface (the server enforces `costs:write`).
    createSavingsEvent: (input) => createCloudSavingsEvent(requireOrgId(), input),
    updateSavingsEvent: (eventId, input) => updateCloudSavingsEvent(requireOrgId(), eventId, input),
    annotateSavingsEvent: (eventId, input) =>
      annotateCloudSavingsEvent(requireOrgId(), eventId, input),
    deleteSavingsEvent: (eventId) => deleteCloudSavingsEvent(requireOrgId(), eventId),
    updateSavingsSettings: (settings) => saveCloudSavingsSettings(requireOrgId(), settings),
    listSavingsCostCentres: () => listCloudCostCentresForCosts(requireOrgId()),
    searchSavingsResources: (query) => searchCloudSavingsResources(requireOrgId(), query),
  };
}
