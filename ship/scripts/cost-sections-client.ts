import sections from "./cost-sections.json";

// This panel's desktop client bypasses the common HTTP fixture. Give its
// methods the same local responses and wrappers as the native transport.
// Presence of a write method controls visibility, as on the desktop client.
// This replay exercises read-only controls and rejects unexpected mutations.
export const costSectionClient = `(() => {
  const fixtures = ${JSON.stringify(sections)};
  const read = (path, key) => async () => {
    const value = parityRead(path, fixtures[path]);
    if (value === undefined) throw Error("No cost section fixture for " + path);
    return structuredClone(key ? value[key] : value);
  };
  const unexpected = async () => { throw Error("Unexpected operation in read-only cost section replay"); };
  return {
    getCarbonEstimate: read("/carbon"),
    getCreditBurndown: read("/credits"),
    getCommitments: read("/commitments"),
    getNetworkFlows: read("/network-flows"),
    updateNetworkFlowSettings: unexpected,
    getKubernetesNetwork: unexpected,
    updateKubernetesNetworkSettings: unexpected,
    listAnomalies: read("/costs/anomalies", "anomalies"),
    listCostAlerts: read("/cost-alerts", "alerts"),
    listCostAlertEvents: read("/cost-alerts/events", "events"),
    listEfficiencyAlerts: read("/costs/efficiency-alerts", "events"),
    getEfficiencyAlertSettings: unexpected,
    updateEfficiencyAlertSettings: unexpected,
    listAnomalySuppressions: unexpected,
    getAnomalyPrecision: unexpected,
    getAnomalySettings: unexpected,
    updateAnomalySettings: unexpected,
    createCostAlert: unexpected,
    updateCostAlert: unexpected,
    deleteCostAlert: unexpected,
    getRealizedSavings: read("/savings/realized"),
    createSavingsEvent: unexpected,
    updateSavingsEvent: unexpected,
    annotateSavingsEvent: unexpected,
    deleteSavingsEvent: unexpected,
    updateSavingsSettings: unexpected,
    listBusinessMetrics: read("/business-metrics", "metrics"),
    listUsageUnits: read("/business-metrics/usage-units", "units"),
    createBusinessMetric: unexpected,
    updateBusinessMetric: unexpected,
    deleteBusinessMetric: unexpected,
    listSavedFilters: read("/saved-cost-filters"),
    updateSavedFilter: unexpected,
    deleteSavedFilter: unexpected,
    listScenarioModels: read("/cost-scenarios", "models"),
    createScenarioModel: unexpected,
    updateScenarioModel: unexpected,
    deleteScenarioModel: unexpected,
    getTagCompliance: read("/tag-policy/compliance"),
    getUntaggedSpend: read("/costs/untagged"),
    getShowback: read("/costs/showback"),
  };
})()`;
