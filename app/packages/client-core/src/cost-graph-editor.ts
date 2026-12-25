import { isCompleteCostFilter } from "./cost-filter-match";
import {
  isCostTotalsChart,
  type CostGraphConfig,
  type CostDimensionId,
  type CostMeasure,
} from "./costs";

/**
 * Fold the legacy `binning: "cumulative"` into a bin size plus the toggle, so
 * the editor shows one control per idea. Saving writes the new spelling; the
 * graph it draws is identical.
 */
export function normalizeDisplayConfig(config: CostGraphConfig): CostGraphConfig {
  if (config.binning !== "cumulative") return config;
  return { ...config, binning: "daily", cumulative: true };
}

export function costGraphForMeasure(prev: CostGraphConfig, next: CostMeasure): CostGraphConfig {
  const updated: CostGraphConfig = { ...prev, measure: next === "cost" ? undefined : next };
  if (next !== "usage") delete updated.usageUnit;
  if (next !== "cost") {
    updated.showForecast = false;
    delete updated.scenarioModelId;
    delete updated.adjusted;
    delete updated.unitCostMetricId;
    delete updated.unitCostMode;
    delete updated.unitCostScale;
    delete updated.unitCostUsageUnit;
    delete updated.unitCostLabelFilters;
    delete updated.unitCostGroupByLabel;
    if (isCostTotalsChart(updated.chartType) && next === "count") {
      updated.chartType = "line";
    }
  }
  if (next === "count") delete updated.cumulative;
  return updated;
}

export function costGraphForAxis(
  prev: CostGraphConfig,
  value: "date" | CostDimensionId,
): CostGraphConfig {
  const next: CostGraphConfig = { ...prev };
  delete next.xAxisTagKey;
  if (value === "date") {
    delete next.xAxis;
    delete next.segmentByDate;
    return next;
  }
  next.xAxis = value;
  if (next.groupBy === value) {
    next.groupBy = "none";
    delete next.groupByTagKey;
  }
  next.showForecast = false;
  delete next.scenarioModelId;
  delete next.cumulative;
  if (next.binning === "cumulative") next.binning = "daily";
  if (isCostTotalsChart(next.chartType)) next.chartType = "stacked_bar";
  if (next.measure === "count") delete next.measure;
  delete next.unitCostMetricId;
  delete next.unitCostMode;
  delete next.unitCostScale;
  delete next.unitCostUsageUnit;
  delete next.unitCostLabelFilters;
  delete next.unitCostGroupByLabel;
  return next;
}

export function cleanCostGraphConfig(config: CostGraphConfig): CostGraphConfig {
  const labelFilters = (config.unitCostLabelFilters ?? []).filter((f) => f.values.length > 0);
  return {
    ...config,
    filters: config.filters.filter(isCompleteCostFilter),
    // `false` is the absence of the toggle: stored as absent, like every
    // other display option, so an untouched card's config stays byte-stable.
    ...(config.cumulative ? { cumulative: true } : { cumulative: undefined }),
    unitCostLabelFilters: labelFilters.length > 0 ? labelFilters : undefined,
    // The same rule for the axis options: stored only when they say
    // something, so an untouched card keeps the config it had.
    segmentByDate: config.xAxis && config.segmentByDate ? true : undefined,
    comparisonStyle:
      config.comparePreviousPeriod && config.comparisonStyle === "bars" ? "bars" : undefined,
  } satisfies CostGraphConfig;
}
