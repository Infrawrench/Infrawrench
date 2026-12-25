import type { CustomGraphChart } from "./custom-graphs";
import { formatMoney } from "./costs";

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}/;

export function formatGraphX(x: string | number, locale?: string): string {
  if (typeof x === "number") return String(x);
  if (ISO_DAY_RE.test(x)) {
    const d = new Date(x.length > 10 ? x : `${x}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      const withTime = x.length > 10;
      return d.toLocaleDateString(locale, {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
        ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
      });
    }
  }
  return x;
}

export function formatGraphValue(
  value: number,
  unit?: string,
  currency?: string,
  locale?: string,
): string {
  if (currency) return formatMoney(value, currency, locale);
  const text =
    Math.abs(value) >= 100 ? value.toLocaleString(locale) : String(Number(value.toFixed(2)));
  return unit ? `${text} ${unit}` : text;
}

export interface GraphSeriesDef {
  dataKey: string;
  label: string;
  color?: string | undefined;
}

/** Pivot {x,y} series into recharts rows keyed by x. */
export function pivotGraph(
  spec: Extract<CustomGraphChart, { type: "line" | "area" | "stacked_bar" | "multi_bar" }>,
): {
  rows: Array<Record<string, string | number | null>>;
  series: GraphSeriesDef[];
} {
  const order: Array<string | number> = [];
  const seen = new Set<string | number>();
  for (const s of spec.series) {
    for (const p of s.points) {
      if (!seen.has(p.x)) {
        seen.add(p.x);
        order.push(p.x);
      }
    }
  }
  // Time/number axes read wrong unsorted; mixed/categorical keeps declaration order.
  const sortable =
    order.every((x) => typeof x === "number") ||
    order.every((x) => typeof x === "string" && ISO_DAY_RE.test(x));
  if (sortable) order.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const index = new Map(order.map((x, i) => [x, i]));
  const rows = order.map(
    (x) =>
      ({ __x: typeof x === "number" ? String(x) : x }) as Record<string, string | number | null>,
  );
  const series = spec.series.map((s, i) => {
    const dataKey = `s${i}`;
    for (const p of s.points) {
      const row = rows[index.get(p.x)!];
      if (row) row[dataKey] = p.y;
    }
    return { dataKey, label: s.label ?? s.key, color: s.color };
  });
  return { rows, series };
}
