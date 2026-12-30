import { describe, expect, it } from "vitest";
import { parseEfficiencyGroupBy as parse } from "@cli/commands/efficiency.ts";
import { plain } from "./bindings.mjs";
const parseEfficiencyGroupBy = (s) => plain(parse(s));
describe("k8s-efficiency --group-by", () => {
  it("accepts the fixed groupings", () => {
    expect(parseEfficiencyGroupBy("namespace")).toEqual({
      groupBy: "namespace",
    });
    expect(parseEfficiencyGroupBy("node_pool")).toEqual({
      groupBy: "node_pool",
    });
    expect(parseEfficiencyGroupBy("category")).toEqual({
      groupBy: "category",
    });
  });
  it("treats anything else as a label key", () => {
    expect(parseEfficiencyGroupBy("k8s_pod_label:team")).toEqual({
      groupBy: "label",
      groupByLabelKey: "k8s_pod_label:team",
    });
    expect(parseEfficiencyGroupBy("tag:capacity_type")).toEqual({
      groupBy: "label",
      groupByLabelKey: "capacity_type",
    });
  });
  it("answers null for a value that is only space", () => {
    expect(parseEfficiencyGroupBy("  ")).toBeNull();
  });
});
