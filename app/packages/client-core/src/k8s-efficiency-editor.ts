import type { CostFilter } from "./costs";
import type { KubernetesEfficiencyConfig } from "./k8s-efficiency";

/** The editor's own filter kinds; each is one `CostFilter` on the wire. */
export type EfficiencyFilterKind =
  "cluster" | "region" | "namespace" | "workload" | "node_pool" | "label";

export interface EfficiencyDraftFilter {
  kind: EfficiencyFilterKind;
  /** The label key for `label`; ignored otherwise. */
  labelKey: string;
  op: CostFilter["op"];
  values: string[];
}

const FIXED_TAG_KEYS: Partial<Record<EfficiencyFilterKind, string>> = {
  namespace: "namespace",
  workload: "workload",
  node_pool: "node_pool",
};

export function toEfficiencyDraft(f: CostFilter): EfficiencyDraftFilter {
  if (f.dimension === "account")
    return { kind: "cluster", labelKey: "", op: f.op, values: f.values };
  if (f.dimension === "region") return { kind: "region", labelKey: "", op: f.op, values: f.values };
  const key = f.tagKey ?? "";
  const fixed = (Object.entries(FIXED_TAG_KEYS) as Array<[EfficiencyFilterKind, string]>).find(
    ([, tagKey]) => tagKey === key,
  );
  return fixed
    ? { kind: fixed[0], labelKey: "", op: f.op, values: f.values }
    : { kind: "label", labelKey: key, op: f.op, values: f.values };
}

function fromEfficiencyDraft(d: EfficiencyDraftFilter): CostFilter | null {
  if (d.values.length === 0) return null;
  if (d.kind === "cluster") return { dimension: "account", op: d.op, values: d.values };
  if (d.kind === "region") return { dimension: "region", op: d.op, values: d.values };
  const tagKey = d.kind === "label" ? d.labelKey.trim() : FIXED_TAG_KEYS[d.kind]!;
  if (!tagKey) return null;
  return { dimension: "tag", tagKey, op: d.op, values: d.values };
}

/** Emit the same saved configuration from the desktop and native editors. */
export function effectiveEfficiencyConfig(
  config: KubernetesEfficiencyConfig,
  filters: readonly EfficiencyDraftFilter[],
): KubernetesEfficiencyConfig {
  const wire = filters.map(fromEfficiencyDraft).filter((f): f is CostFilter => f !== null);
  const next: KubernetesEfficiencyConfig = { ...config, filters: wire };
  if (next.groupBy !== "label") delete next.groupByLabelKey;
  if (next.categories && next.categories.length === 0) delete next.categories;
  return next;
}
