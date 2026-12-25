import { expect, it } from "vitest";
import {
  pivotSeries,
  spliceForecast,
  spliceScenario,
  forecastBandOf,
} from "../cost-chart-transform";
import type { CostQueryResponse } from "../costs";

function project(monthly: boolean, cumulative: boolean) {
  const actual = monthly ? "2026-12-01" : "2026-12-30";
  const response: CostQueryResponse = {
    series: [
      { key: "a", currency: "USD", label: "Compute", points: [{ bucket: actual, amount: 80 }] },
    ],
    currencies: ["USD"],
    totals: { USD: 80 },
    forecast: [
      { bucket: "2026-12-31", amount: 12, low: 10, high: 14 },
      { bucket: "2027-01-01", amount: 16, low: 14, high: 18 },
    ],
    scenario: {
      modelId: "add",
      modelName: "Expansion",
      currency: "USD",
      totalDelta: 4,
      points: [
        { bucket: "2026-12-31", amount: 14 },
        { bucket: "2027-01-01", amount: 18 },
      ],
      contributions: [],
      outOfScope: [],
    },
  };
  const pivot = pivotSeries(response.series);
  const bin = monthly ? "monthly" : "daily";
  spliceForecast(pivot, response, bin, cumulative);
  spliceScenario(pivot, response, bin, cumulative);
  return pivot.rows;
}

it("starts both overlays at the last actual, before any future bins", () => {
  const rows = project(false, false);
  expect(rows.map((r) => [r["__forecast__"], r["__scenario__"]])).toEqual([
    [80, 80],
    [12, 14],
    [16, 18],
  ]);
});

it.each([true, false])("counts a partial month's actuals once, cumulative %s", (cumulative) => {
  const rows = project(true, cumulative);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ s0: 80, __forecast__: 92, __scenario__: 94 });
  expect(forecastBandOf(rows[0]!)).toEqual([90, 94]);
  expect(rows[1]).toMatchObject({
    __forecast__: cumulative ? 108 : 16,
    __scenario__: cumulative ? 112 : 18,
  });
});
