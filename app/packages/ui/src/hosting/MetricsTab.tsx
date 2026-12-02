import { useCallback, useEffect, useMemo, useState } from "react";
import { T, useGT } from "gt-react";
import type { HostingService } from "@infrawrench/client-core";
import type { MetricChartNode } from "@infrawrench/plugin-base";
import { MetricChart } from "../components/charts/MetricChart.js";
import { useLiveRefresh } from "../live/index.js";
import {
  HOSTING_METRIC_WINDOWS,
  type HostingMetricWindow,
  type HostingSeriesPoint,
  type HostingServiceMetrics,
} from "./client.js";
import { useProjectScope } from "./context.js";
import { ErrorLine, Segmented, errorText } from "./parts.js";

function series(
  title: string,
  label: string,
  unit: string,
  points: readonly HostingSeriesPoint[],
): MetricChartNode {
  return {
    kind: "metric-chart",
    title,
    series: [
      {
        label,
        unit,
        points: points.map((p) => ({ timestamp: Date.parse(p.at), value: p.value })),
      },
    ],
  };
}

/** A service's requests, errors, latency, CPU, memory and instances over a window. */
export function MetricsTab({ service }: { service: HostingService }) {
  const gt = useGT();
  const { client, projectId, environment } = useProjectScope();
  const [range, setRange] = useState<HostingMetricWindow>("24h");
  const [metrics, setMetrics] = useState<HostingServiceMetrics | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const environmentId = environment?.id ?? null;

  const load = useCallback(async () => {
    if (!environmentId) return;
    try {
      const report = await client.metrics(projectId, environmentId, range);
      setMetrics(report.services.find((s) => s.serviceId === service.id) ?? null);
      setError(null);
    } catch (e) {
      setError(errorText(e, gt("Could not load metrics.")));
    }
  }, [client, projectId, environmentId, range, service.id, gt]);

  useEffect(() => {
    setMetrics(undefined);
    void load();
  }, [load]);
  useLiveRefresh("hosting", {}, load, { fallbackMs: 30_000, enabled: environmentId !== null });

  const charts = useMemo(() => {
    if (!metrics) return [];
    return [
      series(gt("Requests"), gt("Requests"), "", metrics.requests),
      series(gt("Errors"), gt("Errors"), "", metrics.errors),
      series(gt("p95 latency"), gt("p95"), "ms", metrics.p95Ms),
      series(gt("CPU"), gt("CPU"), "ms", metrics.cpuMs),
      series(gt("Memory"), gt("Memory"), "MiB", metrics.memoryMb),
      series(gt("Instances"), gt("Instances"), "", metrics.instances),
    ];
  }, [metrics, gt]);

  const windowLabels: Record<HostingMetricWindow, string> = {
    "1h": gt("1 hour"),
    "24h": gt("24 hours"),
    "7d": gt("7 days"),
    "30d": gt("30 days"),
  };

  return (
    <div className="space-y-4">
      <Segmented
        label={gt("Window")}
        value={range}
        onChange={setRange}
        options={HOSTING_METRIC_WINDOWS.map((w) => ({ id: w, label: windowLabels[w] }))}
      />
      <ErrorLine message={error} />
      {metrics === undefined && !error ? (
        <p className="text-sm text-on-surface-faint">
          <T>Loading...</T>
        </p>
      ) : null}
      {metrics === null ? (
        <p className="text-sm text-on-surface-faint">
          <T>No data for this window</T>
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-4">
        {charts.map((chart) => (
          <div key={chart.title} className="rounded-lg border border-border bg-surface p-3">
            {chart.series[0]?.points.length ? (
              <MetricChart node={chart} />
            ) : (
              <>
                <h3 className="mb-2 text-sm font-medium text-on-surface-secondary">
                  {chart.title}
                </h3>
                <p className="text-xs text-on-surface-faint">
                  <T>No data</T>
                </p>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
